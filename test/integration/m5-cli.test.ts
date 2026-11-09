import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { ocuparPista } from '../../src/core/lanes.js';
import { atualizarTarefa, criarTarefa } from '../../src/core/state.js';
import { createProgram } from '../../src/cli/program.js';
import { baseWorkspace } from '../helpers/config.js';

/** Comandos do M5 rodados in-process contra um workspace temporário com repo git real. */
let raiz: string;
let saida: string[];
let erros: string[];

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], { cwd, stdio: 'ignore' });
}

async function rodar(...args: string[]): Promise<void> {
  await createProgram().exitOverride().parseAsync(['node', 'orchestra', ...args]);
}

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-m5cli-'));
  const shared = join(raiz, 'app');
  await mkdir(shared);
  git(shared, 'init', '-q', '-b', 'main');
  await writeFile(join(shared, 'README.md'), '# app\n');
  git(shared, 'add', '.');
  git(shared, 'commit', '-q', '-m', 'init');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-claude'), '-b', 'pc');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-antigravity'), '-b', 'pa');
  // config do workspace (o doctor/status leem o orchestra.config.json)
  await writeFile(join(raiz, 'orchestra.config.json'), JSON.stringify(baseWorkspace(raiz), null, 2));
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function capturar(): void {
  saida = [];
  erros = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => {
    saida.push(String(s));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => {
    erros.push(String(s));
    return true;
  });
}

describe('orchestra status / lane / logs (M5, workspace temporário)', () => {
  it('status mostra pistas livres em português', async () => {
    capturar();
    await rodar('status', '--workspace', raiz);
    const texto = saida.join('');
    expect(texto).toContain('Pistas:');
    expect(texto).toContain('livre');
    expect(texto).toContain('Tarefas recentes:');
  });

  it('lane status mostra worktrees limpas e alteração não commitada', async () => {
    await writeFile(join(raiz, 'app-claude', 'suja.txt'), 'x\n');
    capturar();
    await rodar('lane', 'status', 'claude', '--workspace', raiz);
    expect(saida.join('')).toContain('app: suja (1 alteração(ões))');
    await rm(join(raiz, 'app-claude', 'suja.txt'));
  });

  it('lane release libera a pista e avisa que a worktree não foi tocada', async () => {
    const t = await criarTarefa(join(raiz, '.orchestra'), 'teste release');
    expect((await ocuparPista(await cfgDoWorkspace(), 'antigravity', t.id)).ok).toBe(true);
    capturar();
    await rodar('lane', 'release', 'antigravity', '--workspace', raiz);
    expect(saida.join('')).toContain('pista antigravity liberada');
    expect(saida.join('')).toContain('não foram alteradas');
  });

  it('lane release com pista inválida falha com mensagem clara', async () => {
    capturar();
    await rodar('lane', 'release', 'xpto', '--workspace', raiz);
    expect(erros.join('')).toContain('pista inválida');
    expect(process.exitCode).toBe(1);
  });

  it('logs mostra os eventos da tarefa em ordem', async () => {
    const dirEstado = join(raiz, '.orchestra');
    const t = await criarTarefa(dirEstado, 'tarefa com eventos');
    await atualizarTarefa(dirEstado, t.id, { status: 'done' }, 'task_done');
    capturar();
    await rodar('logs', t.id, '--workspace', raiz);
    const texto = saida.join('');
    expect(texto.indexOf('task_created')).toBeLessThan(texto.indexOf('task_done'));
  });

  it('logs de tarefa inexistente falha; --raw sem saída informa isso', async () => {
    capturar();
    await rodar('logs', 'nao-existe', '--workspace', raiz);
    expect(erros.join('')).toContain('não encontrada');
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    const t = await criarTarefa(join(raiz, '.orchestra'), 'sem brutos');
    capturar();
    await rodar('logs', t.id, '--raw', '--workspace', raiz);
    expect(saida.join('')).toContain('sem saída bruta registrada');
  });

  it('status com id de tarefa inexistente falha', async () => {
    capturar();
    await rodar('status', 'nao-existe', '--workspace', raiz);
    expect(erros.join('')).toContain('não encontrada');
  });
});

async function cfgDoWorkspace() {
  const ws = baseWorkspace(raiz);
  return resolveConfig(ws, await loadDefaults(), join(raiz, 'orchestra.config.json'));
}
