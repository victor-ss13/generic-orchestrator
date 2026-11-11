import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedConfig } from '../../src/config/load.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { lerEventos, lerTarefa, pastaTarefa } from '../../src/core/state.js';
import { criarAmbiente, devReport, editaProducao, PLANO_SEM_MIGRATION, reviewReport, testReport, type Ambiente, type PassoRoteiro } from '../helpers/pipeline-env.js';

/**
 * M10b1 (B1-2b): plano × diff por pista (pendência 18). Só CLIs falsas; nenhuma chamada real.
 * Plano com arquivos explícitos; o Developer falso grava arquivos na worktree da pista.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let amb: Ambiente;
beforeAll(async () => {
  amb = await criarAmbiente();
});
afterAll(async () => {
  await amb.destruir();
});
beforeEach(async () => {
  await amb.reset();
});

const deps = (): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });
const cfgCom = (pipeline: Partial<ResolvedConfig['pipeline']>, extra: Partial<ResolvedConfig> = {}): ResolvedConfig => ({ ...amb.cfg, ...extra, pipeline: { ...amb.cfg.pipeline, ...pipeline } });
const rodar = (opts: Partial<OpcoesRun> = {}, cfg: ResolvedConfig = amb.cfg) => executarRun(cfg, { descricao: 'x', tier: 2, ...opts }, deps());
const eventos = (id: string) => lerEventos(amb.cfg.stateDir, id);

/** Plano com a seção 3 (arquivos a alterar) dada. */
const plano = (secao3: string): PassoRoteiro => ({ text: PLANO_SEM_MIGRATION.replace('- src/a.ts — muda a constante', secao3) });
const wt = () => amb.wt('app', 'claude');
const arquivo = (rel: string, marca = 'x') => ({ path: join(wt(), ...rel.split('/')), content: `export const v = '${marca}';\n` });
const dev = (...extras: string[]): PassoRoteiro => ({
  text: devReport('{{iter}}'),
  writes: [...editaProducao(wt(), 'dev-{{iter}}'), ...extras.map((e) => arquivo(e))],
});
const rev = (): PassoRoteiro => ({ text: reviewReport('{{iter}}', 'APPROVED') });
const tst = (): PassoRoteiro => ({ text: testReport('{{iter}}', 'PASSED') });
const handoffDoReviewer = (id: string) => readFile(join(pastaTarefa(amb.cfg.stateDir, id), 'iter-01', 'handoff-reviewer.md'), 'utf8');
const mismatch = async (id: string) => (await eventos(id)).find((e) => e.event === 'plan_diff_mismatch');

describe('plano × diff: modo warn (padrão)', () => {
  it('igual: sem evento, sem seção no handoff do Reviewer, planDiff vazio', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toBeUndefined();
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.planDiff ?? null).toBeNull();
    expect(await handoffDoReviewer(t.id)).not.toMatch(/Plano × diff/);
  });

  it('arquivo extra: evento plan_diff_mismatch, lista no handoff do Reviewer, tarefa segue (done)', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev('src/extra.ts')], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    const ev = await mismatch(t.id);
    expect(ev).toMatchObject({ iter: 1, modo: 'warn', previstos: ['src/a.ts'], extras: ['src/extra.ts'], faltando: [] });
    const h = await handoffDoReviewer(t.id);
    expect(h).toMatch(/Plano × diff/);
    expect(h).toMatch(/Alterados fora do plano: src\/extra\.ts/);
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toMatch(/Plano × diff \(iteração 1, modo warn\)/);
  });

  it('arquivo faltando: previsto e não alterado', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda\n- src/c.ts — muda também')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toMatchObject({ extras: [], faltando: ['src/c.ts'] });
    expect(await handoffDoReviewer(t.id)).toMatch(/Previstos e não alterados: src\/c\.ts/);
  });

  it('arquivos de teste alterados não são extras (testPathGlobs)', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev('src/a.test.ts')], reviewer: [rev()], tester: [tst()] });
    const t = await rodar({}, cfgCom({}, { testPathGlobs: ['**/*.test.*'] }));
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toBeUndefined();
  });

  it('plano sem lista de arquivos: nada a comparar (plan_diff_skipped), sem divergência', async () => {
    await amb.roteiro({ planner: [plano('- Nenhum.')], developer: [dev('src/extra.ts')], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toBeUndefined();
    expect((await eventos(t.id)).find((e) => e.event === 'plan_diff_skipped')).toMatchObject({ motivo: 'plano_sem_lista_de_arquivos' });
  });

  it('plano com o prefixo da worktree no caminho: reconhecido (sem falso positivo)', async () => {
    await amb.roteiro({ planner: [plano('- `app-claude/src/a.ts`: muda a constante')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toBeUndefined();
  });

  it('plano no formato real (1 arquivo + sub-itens de propriedades): sem falso "faltando"', async () => {
    const secao = '- `src/a.ts`: inserir `/// <summary>` em cada propriedade.\n  - `Id`: identificador.\n  - `Name`: nome; obrigatório.\n  - `Owner`: navegação; validada em `Validate()`.';
    await amb.roteiro({ planner: [plano(secao)], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(await mismatch(t.id)).toBeUndefined();
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.arquivosPrevistos).toEqual(['src/a.ts']);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_ready')).toMatchObject({ arquivos: 1 });
  });
});

describe('plano × diff: modo block', () => {
  it('arquivo extra: needs_user plan_diff_mismatch ANTES do Reviewer; resume segue para a etapa seguinte', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev('src/extra.ts')], reviewer: [rev()], tester: [tst()] });
    const cfg = cfgCom({ planDiffCheck: 'block' });
    const t = await rodar({}, cfg);
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('plan_diff_mismatch');
    expect(t.detalhe).toMatch(/Fora do plano: src\/extra\.ts/);
    expect((await amb.chamadas()).filter((c) => c.papel === 'reviewer')).toHaveLength(0);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_diff_mismatch')).toMatchObject({ modo: 'block' });
    const r = await retomarTarefa(cfg, t.id, deps());
    expect(r.status).toBe('done'); // o usuário aceitou: segue para o Reviewer
    expect((await amb.chamadas()).filter((c) => c.papel === 'reviewer')).toHaveLength(1);
    expect((await amb.chamadas()).filter((c) => c.papel === 'developer')).toHaveLength(1); // não repetiu o Developer
  });

  it('igual: block não interfere', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar({}, cfgCom({ planDiffCheck: 'block' }));
    expect(t.status).toBe('done');
  });
});

describe('plano × diff: modo off', () => {
  it('não compara: sem evento nem seção, mesmo com arquivo extra', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts — muda a constante')], developer: [dev('src/extra.ts')], reviewer: [rev()], tester: [tst()] });
    const t = await rodar({}, cfgCom({ planDiffCheck: 'off' }));
    expect(t.status).toBe('done');
    const ev = await eventos(t.id);
    expect(ev.some((e) => e.event === 'plan_diff_mismatch' || e.event === 'plan_diff_skipped')).toBe(false);
    expect(await handoffDoReviewer(t.id)).not.toMatch(/Plano × diff/);
  });
});
