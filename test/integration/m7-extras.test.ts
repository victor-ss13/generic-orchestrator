import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { acompanharLogs } from '../../src/core/logs.js';
import { salvarPatchDeSeguranca, LIMITE_ARQUIVO_NAO_RASTREADO } from '../../src/core/safety-patch.js';
import { atualizarTarefa, criarTarefa, registrarEvento } from '../../src/core/state.js';
import { baseWorkspace } from '../helpers/config.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

let raiz: string;

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-m7x-'));
  const shared = join(raiz, 'app');
  await mkdir(shared);
  git(shared, 'init', '-q', '-b', 'main');
  await writeFile(join(shared, 'a.txt'), 'um\n');
  await writeFile(join(shared, 'bin.dat'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 0]));
  git(shared, 'add', '.');
  git(shared, 'commit', '-q', '-m', 'init');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-claude'), '-b', 'pc');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-antigravity'), '-b', 'pa');
  await writeFile(join(raiz, 'orchestra.config.json'), JSON.stringify(baseWorkspace(raiz), null, 2));
});
afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

describe('patch de segurança', () => {
  it('guarda diff binário, staged, arquivos novos pequenos e lista os grandes; nunca escreve no repo', async () => {
    const wt = join(raiz, 'app-claude');
    await writeFile(join(wt, 'a.txt'), 'um\ndois\n'); // modificado
    await writeFile(join(wt, 'bin.dat'), Buffer.from([9, 8, 7, 0, 0, 255])); // binário modificado
    await writeFile(join(wt, 'staged.txt'), 'novo staged\n');
    git(wt, 'add', 'staged.txt'); // staged (o diff contra HEAD precisa pegá-lo)
    await writeFile(join(wt, 'novo.txt'), 'pequeno\n'); // não rastreado pequeno
    await writeFile(join(wt, 'grande.bin'), Buffer.alloc(LIMITE_ARQUIVO_NAO_RASTREADO + 10, 1)); // não rastreado grande
    const antes = git(wt, 'status', '--porcelain');

    const salvo = await salvarPatchDeSeguranca({
      stateDir: join(raiz, '.orchestra'),
      taskId: 't1',
      nome: 'iter-01-reviewer-01',
      pastas: [{ repo: 'app', dir: wt }],
    });
    expect(salvo.falhou).toBe(false);
    expect(salvo.dir.startsWith(join(raiz, '.orchestra'))).toBe(true);
    expect(git(wt, 'status', '--porcelain')).toBe(antes); // o repositório não foi tocado

    const patch = await readFile(join(salvo.dir, 'app.patch'));
    expect(patch.toString('latin1')).toContain('dois');
    expect(patch.toString('latin1')).toContain('staged.txt');
    expect(patch.toString('latin1')).toContain('GIT binary patch'); // --binary

    const item = salvo.manifesto.repos[0]!;
    expect(item.copiados).toEqual(['novo.txt']);
    expect(item.grandes.map((g) => g.caminho)).toEqual(['grande.bin']);
    expect(await readFile(join(salvo.dir, 'untracked', 'app', 'novo.txt'), 'utf8')).toBe('pequeno\n');
    expect(existsSync(join(salvo.dir, 'untracked', 'app', 'grande.bin'))).toBe(false);

    const rest = await readFile(join(salvo.dir, 'RESTAURAR.md'), 'utf8');
    expect(rest).toContain('git apply --binary');
    expect(rest).toContain('grande.bin');
    expect(rest).toContain('descartam alterações');

    // O patch realmente restaura: aplicar o diff numa cópia limpa reproduz o estado.
    const limpo = join(raiz, 'restaurado');
    git(join(raiz, 'app'), 'worktree', 'add', '-q', limpo, '-b', 'restaurado');
    git(limpo, 'apply', '--binary', join(salvo.dir, 'app.patch'));
    const lf = (s: string): string => s.replace(/\r\n/g, '\n'); // core.autocrlf do Windows
    expect(lf(await readFile(join(limpo, 'a.txt'), 'utf8'))).toBe('um\ndois\n');
    expect(await readFile(join(limpo, 'bin.dat'))).toEqual(Buffer.from([9, 8, 7, 0, 0, 255]));
    expect(lf(await readFile(join(limpo, 'staged.txt'), 'utf8'))).toBe('novo staged\n');
  });

  it('repo inacessível: falhou=true e o erro vai no manifesto (a chamada não deve prosseguir)', async () => {
    const salvo = await salvarPatchDeSeguranca({
      stateDir: join(raiz, '.orchestra'),
      taskId: 't2',
      nome: 'x',
      pastas: [{ repo: 'fantasma', dir: join(raiz, 'nao-existe') }],
    });
    expect(salvo.falhou).toBe(true);
    expect(salvo.manifesto.repos[0]?.erro).toBeTruthy();
  });
});

describe('(m) logs --follow acompanha tarefa ativa e termina quando ela finaliza', () => {
  it('imprime eventos novos enquanto ativa e para no estado final', async () => {
    const stateDir = join(raiz, '.orchestra-follow');
    const t = await criarTarefa(stateDir, 'seguir');
    await atualizarTarefa(stateDir, t.id, { status: 'developing', pid: process.pid });

    const linhas: string[] = [];
    let terminou = false;
    const seguindo = acompanharLogs({ cfg: { stateDir }, id: t.id, saida: (l) => linhas.push(l), intervaloMs: 10, seguir: true }).then((s) => {
      terminou = true;
      return s;
    });

    await new Promise((r) => setTimeout(r, 80));
    expect(terminou).toBe(false); // tarefa ativa: continua acompanhando
    expect(linhas.some((l) => l.includes('task_created'))).toBe(true);

    await registrarEvento(stateDir, t.id, { event: 'role_started', role: 'reviewer' });
    await new Promise((r) => setTimeout(r, 80));
    expect(linhas.some((l) => l.includes('role_started'))).toBe(true);
    expect(terminou).toBe(false);

    await registrarEvento(stateDir, t.id, { event: 'task_finished', status: 'done' });
    await atualizarTarefa(stateDir, t.id, { status: 'done', pid: null });
    expect(await seguindo).toBe('done');
    expect(linhas.some((l) => l.includes('task_finished'))).toBe(true); // evento final não se perde
    expect(linhas[linhas.length - 1]).toContain('estado final: done');
    // cada evento aparece uma vez
    expect(linhas.filter((l) => l.includes('role_started'))).toHaveLength(1);
  });

  it('tarefa estacionada (waiting_lock sem processo) também encerra o acompanhamento', async () => {
    const stateDir = join(raiz, '.orchestra-follow2');
    const t = await criarTarefa(stateDir, 'parada');
    await atualizarTarefa(stateDir, t.id, { status: 'waiting_lock', pid: null, motivo: 'lock x' });
    const linhas: string[] = [];
    const s = await acompanharLogs({ cfg: { stateDir }, id: t.id, saida: (l) => linhas.push(l), intervaloMs: 10, seguir: true });
    expect(s).toBe('waiting_lock');
    expect(linhas[linhas.length - 1]).toContain('estacionado');
  });

  it('Ctrl+C (AbortSignal) interrompe o acompanhamento de uma tarefa ainda ativa', async () => {
    const stateDir = join(raiz, '.orchestra-follow3');
    const t = await criarTarefa(stateDir, 'ativa');
    await atualizarTarefa(stateDir, t.id, { status: 'testing', pid: process.pid });
    const ac = new AbortController();
    const p = acompanharLogs({ cfg: { stateDir }, id: t.id, saida: () => undefined, intervaloMs: 10, seguir: true, signal: ac.signal });
    setTimeout(() => ac.abort(), 50);
    expect(await p).toBeUndefined();
  });

  it('sem --follow imprime o que há e volta', async () => {
    const stateDir = join(raiz, '.orchestra-follow4');
    const t = await criarTarefa(stateDir, 'x');
    const linhas: string[] = [];
    expect(await acompanharLogs({ cfg: { stateDir }, id: t.id, saida: (l) => linhas.push(l), seguir: false })).toBeUndefined();
    expect(linhas).toHaveLength(1);
  });
});

describe('CLI: run --dry-run, erros de uso e resume (in-process, sem chamar CLI)', () => {
  let saida: string[];
  let erros: string[];
  const capturar = (): void => {
    saida = [];
    erros = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (saida.push(String(s)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (erros.push(String(s)), true));
  };
  const rodar = (...args: string[]) => createProgram().exitOverride().parseAsync(['node', 'orchestra', ...args]);
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('run --dry-run grava os handoffs e sai com 0', async () => {
    capturar();
    await rodar('run', 'ajustar constante', '--dry-run', '--tier', '2', '--authorize', 'app', '--workspace', raiz);
    const texto = saida.join('');
    expect(process.exitCode).toBe(0);
    expect(texto).toContain('Dry-run: nenhuma CLI foi chamada');
    const cfg = resolveConfig(baseWorkspace(raiz), await loadDefaults(), join(raiz, 'orchestra.config.json'));
    const id = /Tarefa (\d{8}-\d{4}-[0-9a-f]{4})/.exec(texto)?.[1];
    expect(id).toBeTruthy();
    expect(existsSync(join(cfg.stateDir, 'runs', id!, 'iter-01', 'handoff-developer.md'))).toBe(true);
  });

  it('opções inválidas: exit 1 e mensagem', async () => {
    capturar();
    await rodar('run', 'x', '--tier', '9', '--workspace', raiz);
    expect(process.exitCode).toBe(1);
    expect(erros.join('')).toContain('--tier');

    process.exitCode = undefined;
    capturar();
    await rodar('run', 'x', '--repos', 'nada', '--workspace', raiz);
    expect(process.exitCode).toBe(1);
    expect(erros.join('')).toContain('desconhecido');

    process.exitCode = undefined;
    capturar();
    await rodar('resume', 'nao-existe', '--workspace', raiz);
    expect(process.exitCode).toBe(1);
    expect(erros.join('')).toContain('não encontrada');
  });

  it('logs --follow de tarefa já finalizada termina na hora', async () => {
    capturar();
    await rodar('run', 'y', '--dry-run', '--tier', '2', '--workspace', raiz);
    const id = /Tarefa (\d{8}-\d{4}-[0-9a-f]{4})/.exec(saida.join(''))![1]!;
    capturar();
    await rodar('logs', id, '--follow', '--workspace', raiz);
    expect(saida.join('')).toContain('dry_run_finished');
    expect(saida.join('')).toContain('estado final');
  });
});
