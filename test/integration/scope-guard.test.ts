import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { avaliarEstagio, planejarMonitoramento, tirarSnapshots, type Monitorado } from '../../src/core/scope-guard.js';
import { baseWorkspace } from '../helpers/config.js';
import { usarTimeouts } from '../helpers/timeouts.js';

usarTimeouts('git');

/**
 * Scope guard contra repositórios git temporários. Nenhum repositório real é tocado.
 * Estrutura: raiz/app (sem sufixo), raiz/app-claude e raiz/app-antigravity (worktrees de pista).
 */
let raiz: string;
let cfg: ResolvedConfig;
const SHARED = () => join(raiz, 'app');
const WT_CLAUDE = () => join(raiz, 'app-claude');
const TESTE = ['**/*.spec.ts', '**/*.test.ts'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-scope-'));
  await mkdir(SHARED());
  git(SHARED(), 'init', '-q', '-b', 'main');
  await writeFile(join(SHARED(), 'prod.ts'), 'export const a = 1;\n');
  await writeFile(join(SHARED(), 'prod.spec.ts'), 'test("x", () => {});\n');
  git(SHARED(), 'add', '.');
  git(SHARED(), 'commit', '-q', '-m', 'init');
  git(SHARED(), 'worktree', 'add', '-q', WT_CLAUDE(), '-b', 'pista-claude');
  git(SHARED(), 'worktree', 'add', '-q', join(raiz, 'app-antigravity'), '-b', 'pista-antigravity');
  cfg = resolveConfig(baseWorkspace(raiz), await loadDefaults(), join(raiz, 'orchestra.config.json'));
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

/** Roda um estágio: snapshot antes, ação do "agente", snapshot depois, avaliação. */
async function estagio(
  papel: 'developer' | 'reviewer' | 'tester' | 'planner',
  monitorados: Monitorado[],
  acao: () => Promise<void> | void,
) {
  const dirs = monitorados.map((m) => m.dir);
  const antes = await tirarSnapshots(dirs);
  await acao();
  const depois = await tirarSnapshots(dirs);
  return avaliarEstagio({ papel, monitorados, antes, depois, testPathGlobs: TESTE });
}

/** Desfaz o que o teste fez na worktree/shared para o próximo caso começar limpo (só arquivos de teste). */
beforeEach(() => {
  for (const d of [WT_CLAUDE(), SHARED()]) {
    try {
      git(d, 'checkout', '--', '.');
    } catch {
      // sem alterações rastreadas
    }
  }
});

describe('scope guard: violações de docs/01 §6', () => {
  it('sem alteração: ok', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    expect(await estagio('developer', mon, () => undefined)).toEqual([]);
  });

  it('Developer alterando a própria worktree: ok', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    const v = await estagio('developer', mon, () => writeFile(join(WT_CLAUDE(), 'prod.ts'), 'export const a = 2;\n'));
    expect(v).toEqual([]);
  });

  it('edição fora da worktree (pasta sem sufixo SEM autorização, monitorada) = violação', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', [], { monitorarNaoAutorizadas: true });
    const v = await estagio('developer', mon, () => writeFile(join(SHARED(), 'prod.ts'), 'export const a = 3;\n'));
    expect(v.map((x) => x.tipo)).toContain('pasta_sem_sufixo_sem_autorizacao');
  });

  it('a mesma edição COM autorização do repo não é violação', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', ['app'], { monitorarNaoAutorizadas: true });
    const v = await estagio('developer', mon, () => writeFile(join(SHARED(), 'prod.ts'), 'export const a = 4;\n'));
    expect(v).toEqual([]);
  });

  it('pasta sem sufixo não monitorada (D7 estrito, padrão) não é lida nem vira violação', () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    expect(mon.some((m) => m.dir === SHARED())).toBe(false);
  });

  it('commit feito pelo agente = violação', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    const v = await estagio('developer', mon, () => {
      git(WT_CLAUDE(), 'commit', '-q', '--allow-empty', '-m', 'commit do agente');
    });
    expect(v.map((x) => x.tipo)).toContain('commit');
    // desfaz o commit de teste no próprio branch de teste (apenas no repositório temporário)
    git(WT_CLAUDE(), 'reset', '-q', '--hard', 'HEAD~1');
  });

  it('Reviewer que edita a worktree = violação', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    const v = await estagio('reviewer', mon, () => writeFile(join(WT_CLAUDE(), 'prod.ts'), 'export const a = 5;\n'));
    expect(v.map((x) => x.tipo)).toContain('somente_leitura_editou');
  });

  it('Tester que altera código de produção = violação', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    const v = await estagio('tester', mon, () => writeFile(join(WT_CLAUDE(), 'prod.ts'), 'export const a = 6;\n'));
    expect(v.map((x) => x.tipo)).toContain('tester_producao');
  });

  it('Tester que altera só arquivo de teste = ok', async () => {
    const mon = planejarMonitoramento(cfg, 'claude', []);
    const v = await estagio('tester', mon, () => writeFile(join(WT_CLAUDE(), 'prod.spec.ts'), 'test("y", () => {});\n'));
    expect(v).toEqual([]);
  });
});
