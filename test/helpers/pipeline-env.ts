import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import type { ProviderId } from '../../src/config/schema.js';
import { criarProviderAgy } from '../../src/providers/agy.js';
import { criarProviderClaude } from '../../src/providers/claude.js';
import { compilarPadroes } from '../../src/providers/padroes.js';
import type { Provider } from '../../src/providers/provider.js';
import { baseWorkspace } from './config.js';

const FAKE_DIR = fileURLToPath(new URL('../fake-cli/', import.meta.url));
export const FAKE_CLAUDE = join(FAKE_DIR, 'fake-claude.mjs');
export const FAKE_AGY = join(FAKE_DIR, 'fake-agy.mjs');

/** Providers reais apontando para as CLIs falsas (`node fake-*.mjs`, sem shim .cmd: prompts multilinha). */
export function providersFalsos(cfg?: Pick<ResolvedConfig, 'errorPatterns'>): Record<ProviderId, Provider> {
  // Com `cfg`, os padrões de erro vêm da config (M9); sem ele, os provisórios do código.
  return {
    claude: criarProviderClaude(process.execPath, [FAKE_CLAUDE], cfg ? compilarPadroes(cfg.errorPatterns.claude) : undefined),
    antigravity: criarProviderAgy(process.execPath, [FAKE_AGY], cfg ? compilarPadroes(cfg.errorPatterns.antigravity) : undefined),
  };
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// ---------------------------------------------------------------- relatórios sintéticos

export const PLANO_SEM_MIGRATION = [
  '# PLANO — ajuste de teste',
  '## 1. Contexto',
  'Tarefa sintética.',
  '## 3. Arquivos a alterar',
  '- src/a.ts — muda a constante',
  '## 4. Arquivos a criar',
  '- nenhum',
  '## 5. Impacto no BD e migrations',
  'Nenhuma migration; sem alteração de schema.',
  '## 8. Critérios de aceite',
  '- compila',
  '## 9. Estratégia de testes',
  '- teste unitário',
  '## 10. Fora de escopo',
  '- tudo o mais',
  '',
].join('\n');

export const PLANO_COM_MIGRATION = PLANO_SEM_MIGRATION.replace(
  'Nenhuma migration; sem alteração de schema.',
  '- Criar a migration AddCampoX (nova coluna X na tabela Y) e atualizar o ModelSnapshot.',
);

export function devReport(iter: number | string, extra: { migration?: string } = {}): string {
  return [
    `DEV REPORT (ITER ${iter})`,
    '- Alterados: src/a.ts',
    '- Criados: nenhum',
    '- Mudanças: ajuste sintético',
    '- Builds: ok',
    `- Migrations: ${extra.migration ?? 'Nenhuma'}`,
    '- Snapshot EF Core: n/a',
    '- Findings tratados: nenhum',
    '- Riscos/pendências: Nenhum',
    '',
  ].join('\n');
}

export function reviewReport(iter: number | string, status: 'APPROVED' | 'REJECTED'): string {
  const achado = status === 'REJECTED' ? ['[F1][MAJOR] src/a.ts:1 — problema sintético — corrigir'] : [];
  return [`REVIEW REPORT (ITER ${iter})`, ...achado, `REVIEW STATUS: ${status}`, ''].join('\n');
}

export function testReport(iter: number | string, status: 'PASSED' | 'FAILED'): string {
  return [`TEST REPORT (ITER ${iter})`, '- Casos: sintéticos', `TEST STATUS: ${status}`, ''].join('\n');
}

export interface PassoRoteiro {
  text?: string;
  structured?: unknown;
  writes?: Array<{ path: string; content: string }>;
  error?: 'quota' | 'rate-limit' | 'auth' | 'overloaded' | 'malformado' | 'exit' | 'timeout' | 'custom';
  /** Texto do erro (substitui a mensagem padrão do cenário). */
  errorText?: string;
  delayMs?: number;
  /** Negações de permissão simuladas (só fake-claude): `permission_denials` da saída JSON. */
  denials?: Array<{ tool_name: string; tool_input: Record<string, unknown> }>;
  costUsd?: number;
}
export type Roteiro = Partial<Record<'classifier' | 'planner' | 'developer' | 'reviewer' | 'tester', PassoRoteiro[]>>;

export interface ChamadaFalsa {
  provedor: ProviderId;
  papel: string;
  iter: number;
  chamada: number;
  model: string | null;
  mode: string | null;
  settings: string | null;
  disallowed: string[];
  cwd: string;
  pid: number;
}

// ---------------------------------------------------------------- ambiente

export interface Ambiente {
  raiz: string;
  cfg: ResolvedConfig;
  /** Worktree de um repo numa pista. */
  wt(repo: 'app' | 'lib', lane: ProviderId): string;
  shared(repo: 'app' | 'lib'): string;
  providers: Record<ProviderId, Provider>;
  /** Grava o roteiro e aponta ORCH_FAKE_SCRIPT para ele (zera contadores e registro de chamadas). */
  roteiro(r: Roteiro): Promise<void>;
  chamadas(): Promise<ChamadaFalsa[]>;
  /** Volta worktrees e estado ao início (cada teste começa limpo). */
  reset(): Promise<void>;
  destruir(): Promise<void>;
}

/**
 * Workspace temporário com dois repos git (`app`, `lib`), cada um com checkout compartilhado e uma worktree
 * por pista. `app` é repo de schema. Nenhum repositório real é tocado.
 */
export async function criarAmbiente(ajustar?: (ws: Record<string, unknown>) => void): Promise<Ambiente> {
  const raiz = await mkdtemp(join(tmpdir(), 'orch-pipe-'));
  for (const nome of ['app', 'lib'] as const) {
    const shared = join(raiz, nome);
    await mkdir(shared);
    git(shared, 'init', '-q', '-b', 'main');
    await mkdir(join(shared, 'src'));
    await writeFile(join(shared, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(join(shared, 'src', 'a.spec.ts'), 'test("a", () => {});\n');
    git(shared, 'add', '.');
    git(shared, 'commit', '-q', '-m', 'init');
    git(shared, 'worktree', 'add', '-q', join(raiz, `${nome}-claude`), '-b', `${nome}-pc`);
    git(shared, 'worktree', 'add', '-q', join(raiz, `${nome}-antigravity`), '-b', `${nome}-pa`);
  }

  const ws = baseWorkspace(raiz) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  ws.repos.lib = { shared: 'lib', worktrees: { claude: 'lib-claude', antigravity: 'lib-antigravity' } };
  ws.testPathGlobs = ['**/*.spec.ts'];
  ws.schemaRepos = ['app'];
  ajustar?.(ws);
  const cfg = resolveConfig(ws, await loadDefaults(), join(raiz, 'orchestra.config.json'));
  const roteiroPath = join(raiz, '.roteiro', 'roteiro.json');
  const antigaEnv = process.env.ORCH_FAKE_SCRIPT;

  const amb: Ambiente = {
    raiz,
    cfg,
    wt: (repo, lane) => join(raiz, `${repo}-${lane}`),
    shared: (repo) => join(raiz, repo),
    providers: providersFalsos(cfg),
    async roteiro(r) {
      await rm(join(raiz, '.roteiro'), { recursive: true, force: true });
      await mkdir(join(raiz, '.roteiro'), { recursive: true });
      await writeFile(roteiroPath, JSON.stringify(r), 'utf8');
      process.env.ORCH_FAKE_SCRIPT = roteiroPath;
    },
    async chamadas() {
      try {
        return (await readFile(`${roteiroPath}.calls.jsonl`, 'utf8'))
          .split('\n')
          .filter((l) => l.trim() !== '')
          .map((l) => JSON.parse(l) as ChamadaFalsa);
      } catch {
        return [];
      }
    },
    async reset() {
      delete process.env.ORCH_FAKE_SCRIPT;
      await rm(join(raiz, '.roteiro'), { recursive: true, force: true });
      await rm(cfg.stateDir, { recursive: true, force: true });
      for (const nome of ['app', 'lib'] as const) {
        for (const lane of ['claude', 'antigravity'] as const) {
          const d = join(raiz, `${nome}-${lane}`);
          git(d, 'reset', '-q', '--hard', 'HEAD');
          git(d, 'clean', '-q', '-fd');
        }
        const s = join(raiz, nome);
        git(s, 'reset', '-q', '--hard', 'HEAD');
        git(s, 'clean', '-q', '-fd');
      }
    },
    async destruir() {
      if (antigaEnv === undefined) delete process.env.ORCH_FAKE_SCRIPT;
      else process.env.ORCH_FAKE_SCRIPT = antigaEnv;
      await rm(raiz, { recursive: true, force: true });
    },
  };
  return amb;
}

/** Passo que edita o arquivo de produção da worktree (simula o Developer). */
export function editaProducao(wt: string, marca: string): Array<{ path: string; content: string }> {
  return [{ path: join(wt, 'src', 'a.ts'), content: `export const a = '${marca}';\n` }];
}

/** Passo que edita só arquivo de teste. */
export function editaTeste(wt: string, marca: string): Array<{ path: string; content: string }> {
  return [{ path: join(wt, 'src', 'a.spec.ts'), content: `test("${marca}", () => {});\n` }];
}
