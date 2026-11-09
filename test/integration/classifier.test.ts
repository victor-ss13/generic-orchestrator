import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { classificar } from '../../src/core/classifier.js';
import { criarProviderAgy } from '../../src/providers/agy.js';
import { baseWorkspace } from '../helpers/config.js';

/**
 * Integração: classificador + provider real do agy + CLI falsa.
 * A CLI é chamada como `node fake-agy.mjs` (prefixo de argumentos), e NÃO pelo shim .cmd:
 * o prompt do classificador tem quebras de linha, que o cmd.exe não aceita em argv (ver
 * test/integration/providers.test.ts). Nenhuma cota real: o cenário vem de ORCH_FAKE_SCENARIO.
 */
const FAKE_AGY = fileURLToPath(new URL('../fake-cli/fake-agy.mjs', import.meta.url));

let raiz: string;
let cfg: ResolvedConfig;
const provider = () => criarProviderAgy(process.execPath, [FAKE_AGY]);

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-cls-'));
  const ws = baseWorkspace(raiz);
  ws.repos.backend = { shared: 'backend', worktrees: { claude: 'backend-claude', antigravity: 'backend-antigravity' } };
  cfg = resolveConfig(ws, await loadDefaults(), join(raiz, 'orchestra.config.json'));
});

afterEach(() => {
  delete process.env.ORCH_FAKE_SCENARIO;
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

describe('classificador com a CLI falsa do agy', () => {
  it('schema válido: classificação do modelo, tier 1 (fake), repos vazios', async () => {
    process.env.ORCH_FAKE_SCENARIO = 'schema';
    const r = await classificar({ descricao: 'trocar cor do botão', cfg, provider: provider() });
    expect(r).toMatchObject({ tier: 1, origem: 'modelo', reprompts: 0 });
    expect(r.repos).toEqual([]);
  });

  it('resposta fora do formato: 1 reprompt e depois fallback para o tier padrão', async () => {
    process.env.ORCH_FAKE_SCENARIO = 'malformado';
    const r = await classificar({ descricao: 'qualquer', cfg, provider: provider() });
    expect(r.origem).toBe('fallback');
    expect(r.tier).toBe(cfg.routing.defaultTier);
    expect(r.reprompts).toBe(1);
  });

  it('login ausente: fallback direto, sem reprompt', async () => {
    process.env.ORCH_FAKE_SCENARIO = 'auth';
    const r = await classificar({ descricao: 'qualquer', cfg, provider: provider() });
    expect(r.origem).toBe('fallback');
    expect(r.reprompts).toBe(0);
    expect(r.motivoFallback).toContain('não autenticado');
  });
});
