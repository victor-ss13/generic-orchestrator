import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import type { ResolvedConfig } from '../../src/config/load.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { adicionarNaFila } from '../../src/core/scheduler.js';
import { lerEventos, lerTarefa, pastaTarefa } from '../../src/core/state.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';
import {
  criarAmbiente,
  devReport,
  editaProducao,
  PLANO_COM_MIGRATION,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/**
 * M10a-2 (bloco A): modo de validação build-only imposto por código (A-1), regra literal de critérios no handoff do
 * Tester (A-2) e parser de migration (A-3). Só CLIs falsas; nenhuma chamada real.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let amb: Ambiente;
beforeAll(async () => {
  amb = await criarAmbiente((ws) => {
    (ws.repos as Record<string, Record<string, unknown>>).app!.solution = 'App.sln';
  });
});
afterAll(async () => {
  await amb.destruir();
});
beforeEach(async () => {
  await amb.reset();
});

const deps = (): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });
const rodar = (descricao: string, opts: Partial<OpcoesRun> = {}, cfg: ResolvedConfig = amb.cfg) => executarRun(cfg, { descricao, ...opts }, deps());
const eventos = (id: string) => lerEventos(amb.cfg.stateDir, id);
const handoff = (id: string, iter: number, papel: string) => readFile(join(pastaTarefa(amb.cfg.stateDir, id), `iter-${String(iter).padStart(2, '0')}`, `handoff-${papel}.md`), 'utf8');

const planner = (plano = PLANO_SEM_MIGRATION): PassoRoteiro => ({ text: plano });
const dev = (lane: 'claude' | 'antigravity'): PassoRoteiro => ({ text: devReport('{{iter}}'), writes: editaProducao(amb.wt('app', lane), 'dev-{{iter}}') });
const rev = (status: 'APPROVED' | 'REJECTED' = 'APPROVED'): PassoRoteiro => ({ text: reviewReport('{{iter}}', status) });
const tst = (status: 'PASSED' | 'FAILED'): PassoRoteiro => ({ text: testReport('{{iter}}', status) });
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;

/** Regras `allow` do settings gerado para uma chamada (o registro da CLI falsa guarda o CAMINHO do arquivo). */
function allowDe(settings: string | null): string[] {
  if (!settings) return [];
  return (JSON.parse(readFileSync(settings, 'utf8')) as { permissions: { allow?: string[] } }).permissions.allow ?? [];
}

describe('A-1: --validation build-only imposto por código (pista Claude)', () => {
  it('Developer e Tester: settings sem dotnet test (com dotnet build); handoffs de TODOS os papéis declaram a restrição', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev()], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 2, validacao: 'build-only' });
    expect(t.status).toBe('done');
    expect(t.validacao).toBe('build-only');
    const chamadas = await amb.chamadas();
    for (const papel of ['developer', 'tester']) {
      const c = chamadas.find((x) => x.papel === papel)!;
      const allow = allowDe(c.settings);
      expect(allow.some((r) => /dotnet test/.test(r)), `${papel}: dotnet test`).toBe(false);
      expect(allow.some((r) => /^Bash\(dotnet build /.test(r)), `${papel}: dotnet build`).toBe(true);
    }
    for (const papel of PAPEIS) {
      const h = await handoff(t.id, 1, papel);
      expect(h, papel).toMatch(/build-only/);
      expect(h, papel).not.toMatch(/dotnet test \S*App\.sln/); // a forma de comando não está mais listada
    }
    expect(await handoff(t.id, 1, 'planner')).toMatch(/SOMENTE critérios verificáveis por `dotnet build`/);
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('Validação: build-only');
  });

  it('controle: sem a flag (full) o comportamento é o anterior: dotnet test liberado e nenhum texto de build-only', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev()], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('done');
    expect(t.validacao).toBeUndefined();
    const chamadas = await amb.chamadas();
    for (const papel of ['developer', 'tester']) expect(allowDe(chamadas.find((x) => x.papel === papel)!.settings).some((r) => /dotnet test/.test(r)), papel).toBe(true);
    for (const papel of PAPEIS) expect(await handoff(t.id, 1, papel), papel).not.toMatch(/build-only/);
  });

  it('o modo vem da flag, não do texto da tarefa: a frase "pode se limitar a dotnet build" sozinha NÃO tira dotnet test', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev()], tester: [tst('PASSED')] });
    const t = await rodar('Adicione comentários. A validação pode se limitar a dotnet build da solution; não é necessário executar a suíte completa de testes.', { tier: 2 });
    expect(t.status).toBe('done');
    expect(allowDe((await amb.chamadas()).find((x) => x.papel === 'tester')!.settings).some((r) => /dotnet test/.test(r))).toBe(true);
  });

  it('o resume preserva o modo: o Tester retomado depois de repeated_failure continua sem dotnet test', async () => {
    const falha = (n: number): PassoRoteiro => ({
      text: ['TEST REPORT (ITER {{iter}})', '- Critérios de aceite:', `  - [ ] a suíte de testes passa por completo (${n})`, '- Falhas:', '  - suíte de testes com falhas em outros módulos', 'TEST STATUS: FAILED', ''].join('\n'),
    });
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude'), dev('claude')], reviewer: [rev(), rev(), rev()], tester: [falha(1), falha(2), tst('PASSED')] });
    const t = await rodar('x', { tier: 2, validacao: 'build-only' });
    expect(t.motivo).toBe('repeated_failure');
    const cfg2: ResolvedConfig = { ...amb.cfg, limits: { ...amb.cfg.limits, maxRepeatedFailure: 0 } };
    const r = await retomarTarefa(cfg2, t.id, deps());
    expect(r.status).toBe('done');
    expect(r.validacao).toBe('build-only');
    // a retomada reexecuta o Tester da iteração 2 (3ª chamada de Tester): continua em build-only
    const testers = (await amb.chamadas()).filter((c) => c.papel === 'tester');
    expect(testers).toHaveLength(3);
    expect(allowDe(testers[2]!.settings).some((x) => /dotnet test/.test(x))).toBe(false);
    expect(await handoff(t.id, 2, 'tester')).toMatch(/build-only/);
  });

  it('dry-run: handoffs da pista Claude (tier 2) declaram a restrição e não listam dotnet test', async () => {
    const t = await rodar('x', { tier: 2, dryRun: true, validacao: 'build-only' });
    expect(t.status).toBe('done');
    for (const papel of PAPEIS) {
      const h = await handoff(t.id, 1, papel);
      expect(h, papel).toMatch(/Validação \(build-only\)/);
      expect(h, papel).not.toMatch(/dotnet test \S/);
    }
  });

  it('pista Antigravity: a restrição vira recomendação (não imposta) e não há allow-list', async () => {
    const t = await rodar('x', { tier: 1, dryRun: true, validacao: 'build-only' });
    expect(t.route?.lane).toBe('antigravity');
    for (const papel of PAPEIS) {
      const h = await handoff(t.id, 1, papel);
      expect(h, papel).toMatch(/recomendação NÃO imposta por permissão/);
      expect(h, papel).not.toMatch(/Comandos permitidos/);
      expect(h, papel).not.toMatch(/dotnet test \S/);
    }
  });

  it('queue add grava o modo na tarefa', async () => {
    const t = await adicionarNaFila(amb.cfg, { descricao: 'x', tier: 2, validacao: 'build-only' });
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.validacao).toBe('build-only');
    const t2 = await adicionarNaFila(amb.cfg, { descricao: 'y', tier: 2 });
    expect((await lerTarefa(amb.cfg.stateDir, t2.id))?.validacao).toBeUndefined();
  });
});

describe('A-1: flag inválida na CLI', () => {
  let raiz: string;
  let erros: string[];
  beforeAll(async () => {
    raiz = await mkdtemp(join(tmpdir(), 'orch-m10a2-cli-'));
    await writeFile(join(raiz, 'orchestra.config.json'), JSON.stringify(baseWorkspace(raizFicticia()), null, 2));
  });
  afterAll(async () => {
    await rm(raiz, { recursive: true, force: true });
  });
  beforeEach(() => {
    erros = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => {
      erros.push(String(s));
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });
  const cli = (...args: string[]) => createProgram().exitOverride().parseAsync(['node', 'orchestra', ...args]);

  it('run --validation inválido: exit 1, mensagem de uso e nenhuma tarefa criada', async () => {
    await cli('run', 'x', '--dry-run', '--tier', '2', '--validation', 'tudo', '--workspace', raiz);
    expect(process.exitCode).toBe(1);
    expect(erros.join('')).toMatch(/--validation: valor inválido "tudo".*build-only.*full/);
    expect(existsSync(join(raiz, '.orchestra', 'runs'))).toBe(false);
  });
  it('queue add --validation inválido: exit 1', async () => {
    await cli('queue', 'add', 'x', '--validation', 'BUILD', '--workspace', raiz);
    expect(process.exitCode).toBe(1);
    expect(erros.join('')).toMatch(/--validation: valor inválido "BUILD"/);
  });
});

describe('A-2: o handoff do Tester traz a regra literal de critérios (run real com CLIs falsas)', () => {
  it('só o Tester; o texto cita "atribuível" e a evidência de git diff --stat', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev()], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 2 });
    const h = await handoff(t.id, 1, 'tester');
    expect(h).toMatch(/exatamente como está escrito/);
    expect(h).toMatch(/atribuível/);
    expect(h).toMatch(/git diff --stat/);
    for (const papel of ['planner', 'developer', 'reviewer']) expect(await handoff(t.id, 1, papel), papel).not.toMatch(/exatamente como está escrito/);
  });
});

describe('A-3: lock migrations só quando o plano indica migration de verdade', () => {
  const PLANO_NAO_PERGUNTA = PLANO_SEM_MIGRATION.replace(
    'Nenhuma migration; sem alteração de schema.',
    '- Tabelas/colunas/índices/constraints afetados: Nenhum.\n- Migration necessária? Não.\n- Compatibilidade com dados existentes / rollback: Totalmente compatível.',
  );
  const PLANO_SIM_PERGUNTA = PLANO_SEM_MIGRATION.replace('Nenhuma migration; sem alteração de schema.', '- Migration necessária? Sim, criar a tabela Foo.');
  const classif = { structured: { tier: 2, repos: ['app'], needsSchemaChange: false, crossRepo: false, rationale: 'x' } };

  it('"Migration necessária? Não." (frase real do M10a): sem lock e plan_ready com migration false', async () => {
    await amb.roteiro({ classifier: [classif], planner: [planner(PLANO_NAO_PERGUNTA)], developer: [dev('claude')], reviewer: [rev()], tester: [tst('PASSED')] });
    const t = await rodar('x');
    expect(t.status).toBe('done');
    expect(t.locksNecessarios).toEqual([]);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_ready')).toMatchObject({ migration: false, locks: [] });
  });

  it('"Migration necessária? Sim": lock migrations:app adquirido (e liberado no fim)', async () => {
    await amb.roteiro({
      classifier: [classif],
      planner: [planner(PLANO_SIM_PERGUNTA)],
      developer: [{ text: devReport('{{iter}}', { migration: '20261111_Foo' }), writes: editaProducao(amb.wt('app', 'claude'), 'm') }],
      reviewer: [rev()],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x');
    expect(t.status).toBe('done');
    expect(t.locksNecessarios).toEqual(['migrations:app']);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_ready')).toMatchObject({ migration: true, locks: ['migrations:app'] });
  });

  it('controle: o plano com migration real do M7 continua adquirindo o lock', async () => {
    await amb.roteiro({
      classifier: [classif],
      planner: [planner(PLANO_COM_MIGRATION)],
      developer: [{ text: devReport('{{iter}}', { migration: '20261111_AddCampoX' }), writes: editaProducao(amb.wt('app', 'claude'), 'm') }],
      reviewer: [rev()],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x');
    expect(t.locksNecessarios).toEqual(['migrations:app']);
  });
});
