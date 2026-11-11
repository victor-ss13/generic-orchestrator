import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { gitReadonly } from '../../src/git/git.js';
import { liberarPista, lerPistas, ocuparPista, verificarWorktrees } from '../../src/core/lanes.js';
import { recuperarInterrompidas } from '../../src/core/recovery.js';
import { atualizarTarefa, criarTarefa, lerEventos, lerTarefa } from '../../src/core/state.js';
import { linhasStatus } from '../../src/core/visao.js';
import { baseWorkspace } from '../helpers/config.js';
import { usarTimeouts } from '../helpers/timeouts.js';

usarTimeouts('git');

/**
 * Repositório git descartável em tmp, com as duas worktrees de pista. Nunca toca em repos reais.
 */
let raiz: string;
let cfg: ResolvedConfig;
const wtClaude = () => join(raiz, 'app-claude');
const wtAgy = () => join(raiz, 'app-antigravity');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function pidMorto(): Promise<number> {
  const filho = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await new Promise((r) => filho.on('exit', r));
  return filho.pid!;
}

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-lanes-'));
  const shared = join(raiz, 'app');
  await mkdir(shared);
  git(shared, 'init', '-q', '-b', 'main');
  await writeFile(join(shared, 'README.md'), '# app\n');
  git(shared, 'add', '.');
  git(shared, 'commit', '-q', '-m', 'init');
  git(shared, 'worktree', 'add', '-q', wtClaude(), '-b', 'pista-claude');
  git(shared, 'worktree', 'add', '-q', wtAgy(), '-b', 'pista-antigravity');
  cfg = resolveConfig(baseWorkspace(raiz), await loadDefaults(), join(raiz, 'orchestra.config.json'));
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

describe('pistas: ocupar, liberar e worktree limpa', () => {
  it('pista limpa é ocupada; segunda tentativa é recusada', async () => {
    const a = await ocuparPista(cfg, 'claude', 'T-A');
    expect(a.ok).toBe(true);
    const b = await ocuparPista(cfg, 'claude', 'T-B');
    expect(b).toMatchObject({ ok: false });
    if (!b.ok) expect(b.motivo).toContain('ocupada pela tarefa T-A');
    await liberarPista(cfg, 'claude');
  });

  it('pista com worktree suja NÃO aceita tarefa', async () => {
    await writeFile(join(wtClaude(), 'alteracao.txt'), 'x\n');
    const r = await ocuparPista(cfg, 'claude', 'T-SUJA');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo).toContain('não está limpa');
    expect((await lerPistas(cfg)).lanes.claude.status).toBe('idle');
    await rm(join(wtClaude(), 'alteracao.txt'));
  });

  it('liberar altera só o lanes.json: a alteração não commitada permanece na worktree', async () => {
    await ocuparPista(cfg, 'antigravity', 'T-C');
    await writeFile(join(wtAgy(), 'rascunho.txt'), 'trabalho do agente\n');
    const estado = await liberarPista(cfg, 'antigravity');
    expect(estado.status).toBe('idle');
    expect(await readFile(join(wtAgy(), 'rascunho.txt'), 'utf8')).toBe('trabalho do agente\n');
    await rm(join(wtAgy(), 'rascunho.txt'));
  });

  it('verificarWorktrees é somente leitura e reporta alterações', async () => {
    await writeFile(join(wtClaude(), 'x.txt'), 'y\n');
    const s = await verificarWorktrees(cfg, 'claude');
    expect(s.find((w) => w.repo === 'app')?.alteracoes).toHaveLength(1);
    await rm(join(wtClaude(), 'x.txt'));
  });

  it('nada foi escrito dentro das worktrees (git status limpo ao final)', async () => {
    expect(await gitReadonly(wtClaude(), ['status', '--porcelain'])).toBe('');
    expect(await gitReadonly(wtAgy(), ['status', '--porcelain'])).toBe('');
  });
});

describe('recuperação após crash simulado', () => {
  it('tarefa com processo morto vira needs_user: interrupted; pista segue ocupada até lane release', async () => {
    const t = await criarTarefa(cfg.stateDir, 'tarefa que vai cair');
    const morto = await pidMorto();
    await atualizarTarefa(cfg.stateDir, t.id, { status: 'developing', pid: morto, lane: 'claude' }, 'stage_started');
    const ocupada = await ocuparPista(cfg, 'claude', t.id);
    expect(ocupada.ok).toBe(true);

    const recuperadas = await recuperarInterrompidas(cfg);
    expect(recuperadas.map((x) => x.id)).toContain(t.id);
    const depois = await lerTarefa(cfg.stateDir, t.id);
    expect(depois).toMatchObject({ status: 'needs_user', motivo: 'interrupted' });
    expect((await lerEventos(cfg.stateDir, t.id)).map((e) => e.event)).toContain('recovered_interrupted');

    // A pista continua ocupada (não liberada sozinha) e o status mostra o alerta.
    expect((await lerPistas(cfg)).lanes.claude.status).toBe('busy');
    const linhas = await linhasStatus(cfg);
    expect(linhas.join('\n')).toContain('orchestra lane release claude');

    // Após liberar explicitamente, a pista volta a aceitar tarefas.
    await liberarPista(cfg, 'claude');
    expect((await ocuparPista(cfg, 'claude', 'nova')).ok).toBe(true);
    await liberarPista(cfg, 'claude');
  });

  it('tarefa com processo vivo não é marcada como interrompida', async () => {
    const t = await criarTarefa(cfg.stateDir, 'tarefa viva');
    await atualizarTarefa(cfg.stateDir, t.id, { status: 'developing', pid: process.pid }, 'stage_started');
    await recuperarInterrompidas(cfg);
    expect((await lerTarefa(cfg.stateDir, t.id))?.status).toBe('developing');
    await atualizarTarefa(cfg.stateDir, t.id, { status: 'done', pid: null }, 'task_done');
  });
});
