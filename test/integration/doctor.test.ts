import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { runDoctor, type Verificacao } from '../../src/core/doctor.js';
import { baseWorkspace } from '../helpers/config.js';

/**
 * Integração: repositório git descartável em tmp, com as duas worktrees de pista.
 * Nunca toca em repositórios reais. Bins apontam para o próprio node (execPath),
 * então `--version` é real e sem custo.
 */
let raiz: string;
let cfgBase: ResolvedConfig;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function achar(vs: Verificacao[], parte: string): Verificacao | undefined {
  return vs.find((v) => v.titulo.includes(parte));
}

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-doctor-'));
  const shared = join(raiz, 'app');
  await mkdir(shared);
  git(shared, 'init', '-q', '-b', 'main');
  await writeFile(join(shared, 'README.md'), '# app\n');
  git(shared, 'add', '.');
  git(shared, 'commit', '-q', '-m', 'init');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-claude'), '-b', 'pista-claude');
  git(shared, 'worktree', 'add', '-q', join(raiz, 'app-antigravity'), '-b', 'pista-antigravity');

  const defaults = await loadDefaults();
  const ws = baseWorkspace(raiz);
  ws.bins = { claude: process.execPath, agy: process.execPath };
  cfgBase = resolveConfig(ws, defaults, 'teste.json');
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

describe('doctor (integração com git descartável)', () => {
  it('worktrees limpas e binários ok: sem erro', async () => {
    const vs = await runDoctor(cfgBase);
    expect(vs.filter((v) => v.nivel === 'erro')).toEqual([]);
    expect(achar(vs, 'app: worktree claude')).toMatchObject({ nivel: 'ok', detalhe: 'limpa' });
    expect(achar(vs, 'app: worktree antigravity')).toMatchObject({ nivel: 'ok', detalhe: 'limpa' });
  });

  it('checkout compartilhado não é lido pelo git (D7)', async () => {
    const vs = await runDoctor(cfgBase);
    expect(achar(vs, 'app: checkout compartilhado')?.detalhe).toContain('D7');
  });

  it('worktree suja vira aviso com a contagem de alterações', async () => {
    await writeFile(join(raiz, 'app-claude', 'novo.txt'), 'x\n');
    const vs = await runDoctor(cfgBase);
    const v = achar(vs, 'app: worktree claude');
    expect(v?.nivel).toBe('aviso');
    expect(v?.detalhe).toContain('suja: 1 alteração');
  });

  it('worktree ausente vira erro e o doctor não a cria', async () => {
    const ws = baseWorkspace(raiz);
    ws.bins = { claude: process.execPath, agy: process.execPath };
    // O sufixo precisa estar em algum segmento: "app-antigravity/inexistente" é válido.
    ws.repos.app.worktrees.antigravity = 'app-antigravity/inexistente';
    const cfg = resolveConfig(ws, await loadDefaults(), 'teste.json');
    const vs = await runDoctor(cfg);
    const v = achar(vs, 'app: worktree antigravity');
    expect(v?.nivel).toBe('erro');
    expect(v?.detalhe).toContain('ausente');
    expect(await dirExiste(resolve(raiz, 'app-antigravity', 'inexistente'))).toBe(false);
  });

  it('binário inexistente vira erro', async () => {
    const ws = baseWorkspace(raiz);
    ws.bins = { claude: 'nao-existe-orch-xyz', agy: process.execPath };
    const cfg = resolveConfig(ws, await loadDefaults(), 'teste.json');
    const vs = await runDoctor(cfg);
    expect(achar(vs, 'Claude Code: binário')?.nivel).toBe('erro');
  });
});

async function dirExiste(p: string): Promise<boolean> {
  const { stat } = await import('node:fs/promises');
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}
