import { existsSync, readFileSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { definirCooldown, liberarPista, lerPistas } from '../../src/core/lanes.js';
import { calcularSobreposicoes, normalizarCaminhoPrevisto } from '../../src/core/overlap.js';
import { executarRun } from '../../src/core/run.js';
import { adicionarNaFila, cancelarTarefa, pedirParada, Scheduler } from '../../src/core/scheduler.js';
import { lerEventos, lerTarefa, listarTarefas, type Tarefa } from '../../src/core/state.js';
import { processoVivo } from '../../src/core/locks.js';
import { linhasFila, linhasStatus } from '../../src/core/visao.js';
import {
  criarAmbiente,
  devReport,
  git,
  PLANO_COM_MIGRATION,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/** M8: fila e duas pistas simultâneas, só com CLIs falsas. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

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

/** Schedulers criados no teste: encerrados em afterEach, mesmo se o teste falhar antes do shutdown (isolamento, pendência 30). */
const schedulersAtivos: Scheduler[] = [];
const novo = (extra: { drenar?: boolean } = {}) => {
  const s = new Scheduler({ cfg: amb.cfg, deps: { providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0 }, intervaloMs: 20, ...extra });
  schedulersAtivos.push(s);
  return s;
};
afterEach(async () => {
  await Promise.allSettled(schedulersAtivos.splice(0).map((s) => s.shutdown()));
});

/** Roteiro em que todo papel aprova, sem escrever em arquivo, com atraso opcional por chamada. */
function roteiroAprova(delayMs = 0, plano = PLANO_SEM_MIGRATION): Parameters<Ambiente['roteiro']>[0] {
  const d = (p: PassoRoteiro): PassoRoteiro => (delayMs ? { ...p, delayMs } : p);
  return {
    planner: [d({ text: plano })],
    developer: [d({ text: devReport('{{iter}}') })],
    reviewer: [d({ text: reviewReport('{{iter}}', 'APPROVED') })],
    tester: [d({ text: testReport('{{iter}}', 'PASSED') })],
  };
}

async function esperarAte(cond: () => Promise<boolean> | boolean, ms = 60_000, passo = 25): Promise<void> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, passo));
  }
  throw new Error('esperarAte: tempo esgotado');
}

async function janela(id: string): Promise<{ inicio: number; fim: number }> {
  const ev = await lerEventos(amb.cfg.stateDir, id);
  const ini = ev.find((e) => e.event === 'role_started');
  const fim = [...ev].reverse().find((e) => e.event === 'task_finished');
  return { inicio: Date.parse(ini!.at), fim: Date.parse(fim!.at) };
}

const get = async (id: string): Promise<Tarefa> => (await lerTarefa(amb.cfg.stateDir, id))!;

describe('despacho em duas pistas', () => {
  it('pistas diferentes rodam em PARALELO (janelas se sobrepõem; total perto do maior, não da soma)', async () => {
    await amb.roteiro(roteiroAprova(300));
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 }); // claude
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 3 }); // antigravity
    const t0 = Date.now();
    await novo({ drenar: true }).executar();
    const total = Date.now() - t0;

    expect((await get(a.id)).status).toBe('done');
    expect((await get(b.id)).status).toBe('done');
    const ja = await janela(a.id);
    const jb = await janela(b.id);
    expect(jb.inicio).toBeLessThan(ja.fim);
    expect(ja.inicio).toBeLessThan(jb.fim);
    const soma = ja.fim - ja.inicio + (jb.fim - jb.inicio);
    expect(total).toBeLessThan(soma * 0.8); // se fosse serial, total ≈ soma
  });

  it('mesma pista: serializadas, na ordem de chegada, com o motivo da espera visível', async () => {
    await amb.roteiro(roteiroAprova(150));
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 2 });
    const sch = novo({ drenar: true });
    const fim = sch.executar();
    let visto = '';
    await esperarAte(async () => {
      const t = await get(b.id);
      if (t.status === 'waiting_lane') visto = (await linhasStatus(amb.cfg)).join('\n');
      return t.status === 'waiting_lane';
    });
    await fim;

    expect(visto).toMatch(/waiting_lane\s+\[pista claude ocupada pela tarefa/);
    expect(visto).toContain(a.id);
    const ja = await janela(a.id);
    const jb = await janela(b.id);
    expect(jb.inicio).toBeGreaterThanOrEqual(ja.fim);
    expect((await get(b.id)).status).toBe('done');
    expect((await lerPistas(amb.cfg)).lanes.claude.status).toBe('idle');
  });

  it('nunca mais de uma tarefa por pista, mesmo com quatro na fila (2 por pista)', async () => {
    await amb.roteiro(roteiroAprova(80));
    const ids = [
      (await adicionarNaFila(amb.cfg, { descricao: '1', tier: 2 })).id,
      (await adicionarNaFila(amb.cfg, { descricao: '2', tier: 3 })).id,
      (await adicionarNaFila(amb.cfg, { descricao: '3', tier: 2 })).id,
      (await adicionarNaFila(amb.cfg, { descricao: '4', tier: 3 })).id,
    ];
    const sch = novo({ drenar: true });
    let maxClaude = 0;
    let maxAgy = 0;
    const fim = sch.executar();
    while (!(await Promise.race([fim.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 30))]))) {
      const ts = await Promise.all(ids.map(get));
      const ativas = ts.filter((t) => ['planning', 'developing', 'reviewing', 'testing'].includes(t.status));
      maxClaude = Math.max(maxClaude, ativas.filter((t) => t.route?.lane === 'claude').length);
      maxAgy = Math.max(maxAgy, ativas.filter((t) => t.route?.lane === 'antigravity').length);
    }
    expect(maxClaude).toBeLessThanOrEqual(1);
    expect(maxAgy).toBeLessThanOrEqual(1);
    expect(maxClaude + maxAgy).toBeGreaterThan(0);
    for (const id of ids) expect((await get(id)).status).toBe('done');
  });

  it('duas tarefas com migration no mesmo repo, em pistas diferentes: serializadas pelo lock (waiting_lock)', async () => {
    await amb.roteiro(roteiroAprova(250, PLANO_COM_MIGRATION));
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 3 });
    const sch = novo({ drenar: true });
    const fim = sch.executar();
    let linhas = '';
    await esperarAte(async () => {
      const ts = await Promise.all([get(a.id), get(b.id)]);
      const esp = ts.find((t) => t.status === 'waiting_lock');
      if (esp) linhas = (await linhasStatus(amb.cfg)).join('\n');
      return esp !== undefined;
    });
    await fim;

    expect(linhas).toMatch(/waiting_lock\s+\[lock migrations:app em uso pela tarefa/);
    const ta = await get(a.id);
    const tb = await get(b.id);
    expect([ta.status, tb.status]).toEqual(['done', 'done']);
    const esperou = (await lerEventos(amb.cfg.stateDir, a.id)).some((e) => e.event === 'waiting_lock') ? a.id : b.id;
    const outro = esperou === a.id ? b.id : a.id;
    const devEsperou = (await lerEventos(amb.cfg.stateDir, esperou)).find((e) => e.event === 'role_started' && e.role === 'developer');
    const fimOutro = (await janela(outro)).fim;
    expect(Date.parse(devEsperou!.at)).toBeGreaterThanOrEqual(fimOutro); // o Developer de quem esperou só começou depois
    expect(existsSync(join(amb.cfg.stateDir, 'locks', 'migrations_app.lock'))).toBe(false);
  });

  it('cooldown da pista impede o despacho até expirar (e o motivo aparece no status)', async () => {
    await amb.roteiro(roteiroAprova());
    const ate = new Date(Date.now() + 1500);
    await definirCooldown(amb.cfg, 'claude', ate);
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const fim = novo({ drenar: true }).executar();
    await esperarAte(async () => (await get(a.id)).status === 'waiting_lane');
    expect((await get(a.id)).motivo).toContain('em cooldown até');
    expect((await amb.chamadas()).length).toBe(0); // nada despachado enquanto em cooldown
    await fim;
    expect((await get(a.id)).status).toBe('done');
    expect(Date.parse((await lerEventos(amb.cfg.stateDir, a.id)).find((e) => e.event === 'role_started')!.at)).toBeGreaterThanOrEqual(ate.getTime());
  });

  it('pista suja impede o despacho; limpa a worktree, a tarefa segue', async () => {
    await amb.roteiro(roteiroAprova());
    await writeFile(join(amb.wt('app', 'claude'), 'sujeira.txt'), 'x');
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const fim = novo({ drenar: true }).executar();
    await esperarAte(async () => (await get(a.id)).status === 'waiting_lane');
    expect((await get(a.id)).motivo).toMatch(/não está limpa: app \(1 alteração/);
    expect((await linhasFila(amb.cfg)).join('\n')).toMatch(/waiting_lane.*não está limpa/);
    expect((await amb.chamadas()).length).toBe(0);
    git(amb.wt('app', 'claude'), 'clean', '-q', '-fd'); // o usuário resolve
    await fim;
    expect((await get(a.id)).status).toBe('done');
  });

  it('o scheduler classifica a tarefa da fila (uma por vez) e despacha na pista do tier', async () => {
    await amb.roteiro({
      ...roteiroAprova(),
      classifier: [{ structured: { tier: 3, repos: ['lib'], needsSchemaChange: false, crossRepo: false, rationale: 'x' } }],
    });
    const a = await adicionarNaFila(amb.cfg, { descricao: 'sem tier' });
    await novo({ drenar: true }).executar();
    const t = await get(a.id);
    expect(t.status).toBe('done');
    expect(t.route?.lane).toBe('antigravity');
    expect(t.repos).toEqual(['lib']);
    expect((await amb.chamadas()).filter((c) => c.papel === 'classifier')).toHaveLength(1);
  });
});

describe('queue stop / cancel / lock do scheduler', () => {
  it('queue stop encerra o scheduler em execução; um segundo scheduler é recusado', async () => {
    await amb.roteiro(roteiroAprova());
    const sch = novo();
    const fim = sch.executar();
    await esperarAte(() => existsSync(join(amb.cfg.stateDir, 'locks', 'scheduler.lock')));
    await expect(novo().executar()).rejects.toThrow(/já existe um scheduler ativo/);
    expect(await pedirParada(amb.cfg)).toBe(true);
    await fim;
    expect(existsSync(join(amb.cfg.stateDir, 'locks', 'scheduler.lock'))).toBe(false);
    expect(await pedirParada(amb.cfg)).toBe(false); // ninguém ativo
  });

  it('queue cancel: tarefa esperando vira cancelled e a pista que segurava é liberada; em execução é recusado', async () => {
    await amb.roteiro(roteiroAprova());
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    expect((await cancelarTarefa(amb.cfg, a.id)).status).toBe('cancelled');
    await expect(cancelarTarefa(amb.cfg, a.id)).rejects.toThrow(/já terminou/);
    // tarefa "em execução" por outro processo vivo
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 2 });
    const { atualizarTarefa } = await import('../../src/core/state.js');
    await atualizarTarefa(amb.cfg.stateDir, b.id, { status: 'developing', pid: process.ppid });
    await expect(cancelarTarefa(amb.cfg, b.id)).rejects.toThrow(/em execução/);
  });
});

describe('encerramento limpo (shutdown)', () => {
  it('duas pistas em andamento: needs_user interrupted, filhos mortos, sem lock órfão, pistas liberáveis', async () => {
    await amb.roteiro({
      planner: [{ text: PLANO_SEM_MIGRATION }],
      developer: [{ text: devReport('{{iter}}'), delayMs: 120_000 }],
    });
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 3 });
    const sch = novo();
    const fim = sch.executar();
    await esperarAte(async () => (await amb.chamadas()).filter((c) => c.papel === 'developer').length === 2);

    const pids = (await amb.chamadas()).filter((c) => c.papel === 'developer').map((c) => c.pid);
    expect(pids.every((p) => processoVivo(p))).toBe(true); // as CLIs falsas estão rodando

    await sch.shutdown();
    await fim;

    for (const id of [a.id, b.id]) {
      const t = await get(id);
      expect(t.status).toBe('needs_user');
      expect(t.motivo).toBe('interrupted');
      expect(t.stage).toBe('developer');
      expect(t.pid).toBeNull();
      expect(existsSync(join(amb.cfg.stateDir, 'runs', id, 'summary.md'))).toBe(true);
    }
    // sem processos filhos vivos (a árvore foi morta)
    await esperarAte(() => pids.every((p) => !processoVivo(p)), 10_000);
    // sem lock órfão: nem scheduler, nem lanes, nem recursos
    expect((await readdir(join(amb.cfg.stateDir, 'locks'))).filter((n) => n.endsWith('.lock'))).toEqual([]);
    // pistas continuam com as tarefas, e `lane release` as libera
    const pistas = await lerPistas(amb.cfg);
    expect(pistas.lanes.claude).toMatchObject({ status: 'busy', taskId: a.id });
    expect(pistas.lanes.antigravity).toMatchObject({ status: 'busy', taskId: b.id });
    expect((await linhasStatus(amb.cfg)).join('\n')).toContain('tarefa interrompida');
    await liberarPista(amb.cfg, 'claude');
    await liberarPista(amb.cfg, 'antigravity');
    expect((await lerPistas(amb.cfg)).lanes.claude.status).toBe('idle');
  });

  it('durante a classificação: a tarefa vira needs_user interrupted, sem gravar rota de fallback', async () => {
    await amb.roteiro({ classifier: [{ structured: { tier: 2, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'x' }, delayMs: 120_000 }] });
    const a = await adicionarNaFila(amb.cfg, { descricao: 'classificar' });
    const sch = novo();
    const fim = sch.executar();
    await esperarAte(async () => (await amb.chamadas()).some((c) => c.papel === 'classifier'));
    const pid = (await amb.chamadas())[0]!.pid;
    await sch.shutdown();
    await fim;
    const t = await get(a.id);
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('interrupted');
    expect(t.route).toBeUndefined();
    await esperarAte(() => !processoVivo(pid), 10_000);
  });

  it('depois do shutdown, resume (via scheduler) retoma do estágio salvo', async () => {
    await amb.roteiro({
      planner: [{ text: PLANO_SEM_MIGRATION }],
      developer: [{ text: devReport('{{iter}}'), delayMs: 120_000 }, { text: devReport('{{iter}}') }],
      reviewer: [{ text: reviewReport('{{iter}}', 'APPROVED') }],
      tester: [{ text: testReport('{{iter}}', 'PASSED') }],
    });
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const sch = novo();
    const fim = sch.executar();
    await esperarAte(async () => (await amb.chamadas()).some((c) => c.papel === 'developer'));
    await sch.shutdown();
    await fim;
    const { retomarTarefa } = await import('../../src/core/run.js');
    const t = await retomarTarefa(amb.cfg, a.id, { providers: amb.providers, esperar: async () => undefined });
    expect(t.status).toBe('done');
    expect((await amb.chamadas()).filter((c) => c.papel === 'planner')).toHaveLength(1);
  });
});

describe('aviso de sobreposição (advisory)', () => {
  const planoCom = (arquivo: string) => PLANO_SEM_MIGRATION.replace('- src/a.ts — muda a constante', `- ${arquivo} — muda`);

  it('duas tarefas ativas em pistas diferentes preveem o mesmo arquivo no mesmo repo: avisa nas duas, no status e no summary, sem bloquear', async () => {
    await amb.roteiro(roteiroAprova(250, planoCom('src/A.ts')));
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2, repos: ['app'] });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 3, repos: ['app'] });
    const fim = novo({ drenar: true }).executar();
    let status = '';
    await esperarAte(async () => {
      const ts = await Promise.all([get(a.id), get(b.id)]);
      if (ts.some((t) => (t.avisos ?? []).length > 0)) status = (await linhasStatus(amb.cfg)).join('\n');
      return ts.every((t) => (t.avisos ?? []).length > 0);
    });
    await fim;

    for (const [id, outro] of [[a.id, b.id], [b.id, a.id]] as const) {
      const t = await get(id);
      expect(t.status).toBe('done'); // não bloqueou nada
      expect(t.avisos).toHaveLength(1);
      expect(t.avisos![0]).toContain(outro);
      expect(t.avisos![0]).toContain('src/a.ts'); // normalizado
      expect(t.avisos![0]).toContain('Só um aviso');
      const resumo = readFileSync(join(amb.cfg.stateDir, 'runs', id, 'summary.md'), 'utf8');
      expect(resumo).toContain('Sobreposição prevista');
      expect((await lerEventos(amb.cfg.stateDir, id)).some((e) => e.event === 'overlap_warning')).toBe(true);
    }
    expect(status).toContain('⚠ Sobreposição prevista');
  });

  it('arquivos diferentes, repos diferentes ou mesma pista: nenhum aviso', async () => {
    await amb.roteiro(roteiroAprova(150, planoCom('src/outro.ts')));
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2, repos: ['app'] });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 3, repos: ['lib'] }); // repo diferente, mesmo caminho
    await novo({ drenar: true }).executar();
    expect((await get(a.id)).avisos ?? []).toEqual([]);
    expect((await get(b.id)).avisos ?? []).toEqual([]);
  });

  it('cálculo puro: normalização de caminho e filtros', () => {
    expect(normalizarCaminhoPrevisto('.\\Src\\A.ts')).toBe('src/a.ts');
    const base = { description: '', createdAt: '', updatedAt: '', pid: null, motivo: null, lane: null } as const;
    const t = (id: string, lane: 'claude' | 'antigravity', repos: string[], arq: string[], status: Tarefa['status'] = 'developing'): Tarefa =>
      ({ ...base, id, status, repos, arquivosPrevistos: arq, route: { tier: 2, provider: lane, model: 'm', effort: null, lane, fallbackUsed: false } }) as Tarefa;
    const eu = t('eu', 'claude', ['app'], ['x.ts', 'y.ts']);
    expect(calcularSobreposicoes(eu, [t('o', 'antigravity', ['app', 'lib'], ['y.ts', 'z.ts'])])).toEqual([
      { outraId: 'o', outraLane: 'antigravity', repos: ['app'], arquivos: ['y.ts'] },
    ]);
    expect(calcularSobreposicoes(eu, [t('o', 'claude', ['app'], ['y.ts'])])).toEqual([]); // mesma pista
    expect(calcularSobreposicoes(eu, [t('o', 'antigravity', ['lib'], ['y.ts'])])).toEqual([]); // outro repo
    expect(calcularSobreposicoes(eu, [t('o', 'antigravity', ['app'], ['y.ts'], 'done')])).toEqual([]); // não está ativa
  });
});

describe('--classify no dry-run', () => {
  it('com classify faz UMA chamada real ao classificador (e nenhuma outra); sem classify nenhuma', async () => {
    await amb.roteiro({ classifier: [{ structured: { tier: 3, repos: ['lib'], needsSchemaChange: false, crossRepo: false, rationale: 'x' } }] });
    const t = await executarRun(amb.cfg, { descricao: 'x', dryRun: true, classify: true }, { providers: amb.providers });
    expect(t.status).toBe('done');
    expect(t.motivo).toBe('dry_run');
    expect(t.route).toMatchObject({ tier: 3, lane: 'antigravity' });
    expect(t.repos).toEqual(['lib']);
    expect((await amb.chamadas()).map((c) => c.papel)).toEqual(['classifier']);
    expect(existsSync(join(amb.cfg.stateDir, 'runs', t.id, 'iter-01', 'handoff-planner.md'))).toBe(true);
    expect((await lerPistas(amb.cfg)).lanes.antigravity.status).toBe('idle');

    await amb.reset();
    await amb.roteiro({ classifier: [{ structured: { tier: 3, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'x' } }] });
    const sem = await executarRun(amb.cfg, { descricao: 'x', dryRun: true }, { providers: amb.providers });
    expect(sem.route?.tier).toBe(amb.cfg.routing.defaultTier);
    expect(await amb.chamadas()).toEqual([]);
  });

  it('o --help documenta a opção', async () => {
    const { createProgram } = await import('../../src/cli/program.js');
    const run = createProgram().commands.find((c) => c.name() === 'run')!;
    expect(run.helpInformation()).toMatch(/--classify\s+com --dry-run: faz a classificação REAL/);
  });
});

it('a fila não deixa nada dentro dos repositórios gerenciados', async () => {
  for (const repo of ['app', 'lib'] as const) {
    for (const lane of ['claude', 'antigravity'] as const) {
      expect(git(amb.wt(repo, lane), 'status', '--porcelain').trim()).toBe('');
    }
    expect(git(amb.shared(repo), 'status', '--porcelain').trim()).toBe('');
  }
  expect((await listarTarefas(amb.cfg.stateDir)).length).toBe(0); // reset() de cada teste limpou o estado
});
