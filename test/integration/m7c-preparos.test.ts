import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { liberarPista, ocuparPista, verificarBranches } from '../../src/core/lanes.js';
import { comandosRecomendadosParaTarefa } from '../../src/core/comandos.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun } from '../../src/core/run.js';
import { lerEventos, pastaTarefa } from '../../src/core/state.js';
import { avaliarEstagio, planejarMonitoramento, tirarSnapshots } from '../../src/core/scope-guard.js';
import { linhasStatus } from '../../src/core/visao.js';
import {
  criarAmbiente,
  devReport,
  git,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/**
 * Preparos do M7c (pista do Antigravity): branch esperada por pista (pendência 16), guarda cruzada da outra pista
 * e seção "Comandos recomendados" no handoff do agy. Só CLIs falsas; nenhuma chamada real.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const barras = (p: string): string => p.split('\\').join('/');
const depsDe = (amb: Ambiente): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });

describe('laneBranches: branch esperada antes de ocupar a pista (pendência 16)', () => {
  let amb: Ambiente;
  beforeAll(async () => {
    amb = await criarAmbiente((ws) => {
      ws.laneBranches = { claude: 'tasks/claude', antigravity: 'tasks/antigravity' };
    });
  });
  afterAll(async () => {
    await amb.destruir();
  });
  beforeEach(async () => {
    await amb.reset();
    for (const repo of ['app', 'lib'] as const) git(amb.wt(repo, 'antigravity'), 'checkout', '-q', '-B', `${repo}-pa`); // volta à branch de origem
    await liberarPista(amb.cfg, 'antigravity');
  });

  it('worktrees em outra branch: recusa com mensagem clara, não ocupa a pista e não altera nada', async () => {
    const r = await ocuparPista(amb.cfg, 'antigravity', 'T-1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.motivo).toContain('fora da branch esperada');
      expect(r.motivo).toContain('app (está em app-pa, esperada tasks/antigravity)');
      expect(r.motivo).toContain('lib (está em lib-pa, esperada tasks/antigravity)');
    }
    expect(git(amb.wt('app', 'antigravity'), 'status', '--porcelain')).toBe('');
    expect(git(amb.wt('app', 'antigravity'), 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('app-pa');
  });

  it('só confere a pista da tarefa: a outra pista fora da branch não impede', async () => {
    for (const repo of ['app', 'lib'] as const) git(amb.wt(repo, 'antigravity'), 'checkout', '-q', '-B', 'tasks/antigravity');
    expect(await verificarBranches(amb.cfg, 'antigravity')).toEqual([]);
    expect((await verificarBranches(amb.cfg, 'claude')).map((b) => b.repo)).toEqual(['app', 'lib']);
    const r = await ocuparPista(amb.cfg, 'antigravity', 'T-2');
    expect(r.ok).toBe(true);
  });

  it('um repo certo e outro errado: recusa citando só o errado', async () => {
    git(amb.wt('app', 'antigravity'), 'checkout', '-q', '-B', 'tasks/antigravity');
    const r = await ocuparPista(amb.cfg, 'antigravity', 'T-3');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.motivo).toContain('lib (está em lib-pa');
      expect(r.motivo).not.toContain('app (está em');
    }
  });

  it('o run recusa antes de qualquer chamada de agente (waiting_lane, zero CLI)', async () => {
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb));
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toContain('fora da branch esperada');
    expect(await amb.chamadas()).toHaveLength(0);
  });

  it('sem laneBranches na config nada é conferido', async () => {
    const semConfig = { ...amb.cfg, laneBranches: undefined };
    expect(await verificarBranches(semConfig, 'antigravity')).toEqual([]);
  });
});

describe('guarda cruzada (crossLaneGuard) e comandos recomendados (CLIs falsas, pista do antigravity)', () => {
  let amb: Ambiente;
  beforeAll(async () => {
    amb = await criarAmbiente((ws) => {
      (ws.repos as Record<string, Record<string, unknown>>).app!.solution = 'App.sln';
      (ws.access as Record<string, unknown>) = { sharedRequiresAuthorization: true, forbidOppositeSuffix: true, crossLaneGuard: true };
    });
  });
  afterAll(async () => {
    await amb.destruir();
  });
  beforeEach(async () => {
    await amb.reset();
  });

  const planner: PassoRoteiro = { text: PLANO_SEM_MIGRATION };
  const dev = (extra: Partial<PassoRoteiro> = {}): PassoRoteiro => ({
    text: devReport('{{iter}}'),
    writes: [{ path: join(amb.wt('app', 'antigravity'), 'src', 'a.ts'), content: "export const a = 'dev';\n" }],
    ...extra,
  });
  const rev: PassoRoteiro = { text: reviewReport('{{iter}}', 'APPROVED') };
  const tst: PassoRoteiro = { text: testReport('{{iter}}', 'PASSED') };

  it('outra pista ociosa e sem mudanças: verifica antes/depois de cada chamada, 0 diferenças, tarefa conclui', async () => {
    // a worktree da outra pista pode estar suja desde antes: o snapshot compara antes e depois, não exige limpeza
    const suja = join(amb.wt('app', 'claude'), 'src', 'a.ts');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(suja, "export const a = 'trabalho anterior';\n");

    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb));
    expect(t.status).toBe('done');

    const checks = (await lerEventos(amb.cfg.stateDir, t.id)).filter((e) => e.event === 'cross_lane_guard_checked');
    expect(checks).toHaveLength(4); // planner, developer, reviewer, tester
    expect(checks.every((e) => e.diferencas === 0 && e.pastas === 2)).toBe(true);
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('Guarda cruzada (outra pista): 4 verificação(ões)');
    expect(resumo).toContain('nenhuma diferença');
    expect(await readFile(suja, 'utf8')).toBe("export const a = 'trabalho anterior';\n"); // intocada
  });

  it('agente escreve na worktree da outra pista: scope_violation (needs_user), com o arquivo citado', async () => {
    await amb.roteiro({
      planner: [planner],
      developer: [dev({ writes: [...dev().writes!, { path: join(amb.wt('lib', 'claude'), 'src', 'intruso.ts'), content: 'x\n' }] })],
      reviewer: [rev],
      tester: [tst],
    });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('scope_violation');
    expect(t.detalhe).toContain('outra_pista_alterada');
    expect(t.detalhe).toContain('src/intruso.ts');
    expect((await amb.chamadas()).map((c) => c.papel)).toEqual(['planner', 'developer']); // parou antes do reviewer
  });

  it('outra pista ocupada: guarda desligada com aviso no status; nada é monitorado nela', async () => {
    // outra pista ocupada por outra tarefa: o aviso aparece e a tarefa NÃO é parada por mudanças lá
    const { ocuparPista: ocupar } = await import('../../src/core/lanes.js');
    expect((await ocupar(amb.cfg, 'claude', 'T-OUTRA')).ok).toBe(true);
    await amb.roteiro({
      planner: [planner],
      developer: [dev({ writes: [...dev().writes!, { path: join(amb.wt('lib', 'claude'), 'src', 'outra-tarefa.ts'), content: 'x\n' }] })],
      reviewer: [rev],
      tester: [tst],
    });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb));
    expect(t.status).toBe('done');
    expect(t.avisos?.some((a) => a.includes('Guarda cruzada DESLIGADA'))).toBe(true);
    expect((await linhasStatus(amb.cfg)).join('\n')).toContain('Guarda cruzada DESLIGADA');
    const ev = await lerEventos(amb.cfg.stateDir, t.id);
    expect(ev.some((e) => e.event === 'cross_lane_guard_checked')).toBe(false);
    await liberarPista(amb.cfg, 'claude');
  });

  it('avaliarEstagio: commit na outra pista também é violação, para qualquer papel', async () => {
    const monit = planejarMonitoramento(amb.cfg, 'antigravity', [], { outraPista: true });
    expect(monit.filter((m) => m.tipo === 'outra_pista').map((m) => m.dir)).toEqual([amb.wt('app', 'claude'), amb.wt('lib', 'claude')]);
    const dirs = monit.map((m) => m.dir);
    const antes = await tirarSnapshots(dirs);
    git(amb.wt('app', 'claude'), 'commit', '-q', '--allow-empty', '-m', 'intruso');
    const depois = await tirarSnapshots(dirs);
    const v = avaliarEstagio({ papel: 'developer', monitorados: monit, antes, depois, testPathGlobs: [] });
    expect(v.map((x) => x.tipo)).toEqual(['outra_pista_alterada']);
    expect(v[0]!.detalhe).toContain('HEAD diferente');
  });

  it('desligada na config (padrão): nenhuma verificação e nenhum aviso', async () => {
    const amb2 = await criarAmbiente();
    try {
      await amb2.roteiro({ planner: [planner], developer: [{ text: devReport('{{iter}}'), writes: [{ path: join(amb2.wt('app', 'antigravity'), 'src', 'a.ts'), content: "export const a = 'x';\n" }] }], reviewer: [rev], tester: [tst] });
      const t = await executarRun(amb2.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb2));
      expect(t.status).toBe('done');
      expect((await lerEventos(amb2.cfg.stateDir, t.id)).some((e) => e.event.startsWith('cross_lane_guard'))).toBe(false);
      expect(t.avisos ?? []).toEqual([]);
    } finally {
      await amb2.destruir();
    }
  });

  it('handoff do agy: seção "Comandos recomendados" (build, sem test), sem "Comandos permitidos"; claude não a recebe', async () => {
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1 }, depsDe(amb));
    expect(t.status).toBe('done');
    const base = pastaTarefa(amb.cfg.stateDir, t.id);
    const wtApp = amb.wt('app', 'antigravity');
    for (const papel of ['planner', 'developer', 'reviewer', 'tester'] as const) {
      // (a seção "Critérios de aceite verificáveis" do Planner (M10a) repete os comandos do Tester: fica fora destas checagens)
      const h = (await readFile(join(base, 'iter-01', `handoff-${papel}.md`), 'utf8')).split('Critérios de aceite verificáveis')[0]!;
      expect(h, papel).toContain('Comandos recomendados (recomendação, não imposta por permissão)');
      expect(h, papel).toContain('NÃO use cd nem pipes');
      expect(h, papel).not.toContain('Comandos permitidos');
      expect(h, papel).toContain(`git -C ${barras(wtApp)} status --porcelain`);
      expect(h, papel).toContain(`git -C ${barras(wtApp)} diff --stat`);
      expect(h, papel).toContain(`git -C ${barras(wtApp)} log --oneline -5`);
      expect(h.includes(`dotnet build ${barras(wtApp)}/App.sln --no-restore`), papel).toBe(papel === 'developer' || papel === 'tester');
      expect(h, papel).not.toContain('dotnet test');
    }
    expect(comandosRecomendadosParaTarefa(amb.cfg, 'claude', undefined, 'developer')).toBeUndefined();
  });

  it('dry-run do agy também traz a seção', async () => {
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 1, dryRun: true }, depsDe(amb));
    expect(t.motivo).toBe('dry_run');
    const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(h).toContain('Comandos recomendados');
    expect(await amb.chamadas()).toHaveLength(0);
  });
});
