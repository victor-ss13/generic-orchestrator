import { describe, expect, it } from 'vitest';
import { aplicarPisos, classificar, montarPrompt, SCHEMA_CLASSIFICADOR } from '../../src/core/classifier.js';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import type { Provider, RunRequest, RunResult, ErrorKind } from '../../src/providers/provider.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

const defaults = await loadDefaults();

function cfgComRepos(): ResolvedConfig {
  const ws = baseWorkspace(raizFicticia());
  ws.repos.backend = { shared: 'backend', worktrees: { claude: 'backend-claude', antigravity: 'backend-antigravity' } };
  ws.classifierContext = 'Produto de teste.';
  return resolveConfig(ws, defaults, 't.json');
}

function ok(structured: unknown): RunResult {
  return { ok: true, text: '', structured, exitCode: 0, signal: null, timedOut: false, durationMs: 1, rawPaths: { stdout: '', stderr: '' } };
}
function erro(kind: ErrorKind, message = 'falha'): RunResult {
  return { ok: false, text: '', exitCode: 1, signal: null, timedOut: false, durationMs: 1, error: { kind, message }, rawPaths: { stdout: '', stderr: '' } };
}

/** Provider roteirizado: devolve as respostas na ordem e registra as chamadas. */
function roteiro(respostas: RunResult[]): { provider: Provider; chamadas: RunRequest[] } {
  const chamadas: RunRequest[] = [];
  let i = 0;
  const provider: Provider = {
    id: 'antigravity',
    async run(req) {
      chamadas.push(req);
      const r = respostas[Math.min(i, respostas.length - 1)];
      i++;
      if (!r) throw new Error('roteiro vazio');
      return r;
    },
  };
  return { provider, chamadas };
}

const cls = (extra: Record<string, unknown> = {}) => ({
  tier: 2,
  repos: [],
  needsSchemaChange: false,
  crossRepo: false,
  rationale: 'ok',
  ...extra,
});

describe('pisos (02 §2: needsSchemaChange ⇒ ≥4; crossRepo ⇒ ≥5)', () => {
  const pisos = { needsSchemaChange: 4, crossRepo: 5 };
  it.each([
    [2, { needsSchemaChange: false, crossRepo: false }, 2, []],
    [2, { needsSchemaChange: true, crossRepo: false }, 4, ['needsSchemaChange ⇒ tier ≥ 4']],
    [3, { needsSchemaChange: false, crossRepo: true }, 5, ['crossRepo ⇒ tier ≥ 5']],
    [1, { needsSchemaChange: true, crossRepo: true }, 5, ['needsSchemaChange ⇒ tier ≥ 4', 'crossRepo ⇒ tier ≥ 5']],
    [6, { needsSchemaChange: true, crossRepo: true }, 6, []],
  ])('modelo tier %i, flags %j → tier %i', (t, flags, esperado, aplicados) => {
    const r = aplicarPisos(t, flags, pisos);
    expect(r.tier).toBe(esperado);
    expect(r.aplicados).toEqual(aplicados);
  });
});

describe('classificar: caminhos', () => {
  it('--tier forçado vence e não chama o provider', async () => {
    const { provider, chamadas } = roteiro([ok(cls())]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider, tierForcado: 5 });
    expect(r.tier).toBe(5);
    expect(r.origem).toBe('forcado');
    expect(chamadas).toHaveLength(0);
  });

  it('modelo válido: tier do modelo, sem pisos', async () => {
    const { provider } = roteiro([ok(cls({ tier: 2 }))]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(r).toMatchObject({ tier: 2, origem: 'modelo', tierModelo: 2, reprompts: 0 });
  });

  it('piso de schema eleva o tier e registra o motivo', async () => {
    const { provider } = roteiro([ok(cls({ tier: 2, needsSchemaChange: true }))]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(r.tier).toBe(4);
    expect(r.tierModelo).toBe(2);
    expect(r.pisosAplicados).toEqual(['needsSchemaChange ⇒ tier ≥ 4']);
  });

  it('repos desconhecidos são descartados e duplicados removidos', async () => {
    const { provider } = roteiro([ok(cls({ repos: ['backend', 'frontend', 'backend'] }))]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(r.repos).toEqual(['backend']);
    expect(r.reposDescartados).toEqual(['frontend']);
  });

  it('resposta inválida na 1ª tentativa → 1 reprompt → resposta válida na 2ª', async () => {
    const { provider, chamadas } = roteiro([ok(cls({ tier: 9 })), ok(cls({ tier: 3 }))]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(r).toMatchObject({ tier: 3, origem: 'modelo', reprompts: 1 });
    expect(chamadas).toHaveLength(2);
    expect(chamadas[1]?.prompt).toContain('não atendeu ao schema');
  });

  it('duas respostas inválidas → fallback para defaultTier', async () => {
    const { provider, chamadas } = roteiro([ok(cls({ tier: 9 })), ok({ lixo: true })]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(chamadas).toHaveLength(2);
    expect(r).toMatchObject({ tier: defaults.routing.defaultTier, origem: 'fallback', reprompts: 1 });
    expect(r.motivoFallback).toBeDefined();
  });

  it('erro que não é formato (auth) → fallback direto, sem reprompt', async () => {
    const { provider, chamadas } = roteiro([erro('auth')]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(chamadas).toHaveLength(1);
    expect(r).toMatchObject({ origem: 'fallback', reprompts: 0 });
    expect(r.motivoFallback).toBe('falha');
  });

  it('bad-output do provider dispara o reprompt', async () => {
    const { provider, chamadas } = roteiro([erro('bad-output'), ok(cls({ tier: 1 }))]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(chamadas).toHaveLength(2);
    expect(r.tier).toBe(1);
  });

  it('JSON em texto (sem structured) também é aceito', async () => {
    const texto = JSON.stringify(cls({ tier: 3 }));
    const { provider } = roteiro([{ ...ok(undefined), text: texto }]);
    const r = await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(r.tier).toBe(3);
  });

  it('chamada usa schema, cwd neutro e modo plan', async () => {
    const { provider, chamadas } = roteiro([ok(cls())]);
    await classificar({ descricao: 'x', cfg: cfgComRepos(), provider });
    expect(chamadas[0]?.jsonSchema).toBe(SCHEMA_CLASSIFICADOR);
    expect(chamadas[0]?.mode).toBe('plan');
    expect(chamadas[0]?.cwd).toContain('classifier-cwd');
  });
});

describe('montarPrompt', () => {
  it('inclui contexto, repos conhecidos e a tarefa', () => {
    const p = montarPrompt('trocar cor', cfgComRepos());
    expect(p).toContain('Produto de teste.');
    expect(p).toContain('backend');
    expect(p).toContain('Tarefa: trocar cor');
  });
});
