import { execFile } from 'node:child_process';

/**
 * Lista branca estática de subcomandos git. Só leitura: nada que escreva em repositórios
 * gerenciados (sem commit, reset, clean, checkout, restore, stash, push, worktree add/remove...).
 * Cada entrada é o vetor exato de argumentos permitido.
 */
const PERMITIDOS: ReadonlyArray<readonly string[]> = [
  ['status', '--porcelain'],
  // Snapshot do scope guard: lista arquivos dentro de pastas não rastreadas, e o HEAD (detecção de commit).
  ['status', '--porcelain', '--untracked-files=all'],
  ['rev-parse', 'HEAD'],
  ['rev-parse', '--is-inside-work-tree'],
  ['rev-parse', '--show-toplevel'],
  // Conferência da branch esperada da pista (laneBranches), antes de ocupá-la.
  ['rev-parse', '--abbrev-ref', 'HEAD'],
  ['diff', '--stat'],
  ['diff', '--name-status'],
  // M7: resumo final e patch de segurança (somente leitura; --binary só gera texto na saída padrão).
  ['diff', '--stat', 'HEAD'],
  ['diff', '--binary', 'HEAD'],
  ['ls-files', '--others', '--exclude-standard', '-z'],
  ['worktree', 'list', '--porcelain'],
];

export class GitNaoPermitidoError extends Error {
  constructor(args: readonly string[]) {
    super(`comando git não permitido pelo orquestrador (somente leitura): git ${args.join(' ')}`);
    this.name = 'GitNaoPermitidoError';
  }
}

/**
 * `--output` (e `--output=<arquivo>`, e qualquer abreviação `--out…`) faz `git diff`/`git log` GRAVAR em disco: nunca
 * passa, mesmo que um dia entre na lista exata por engano (pendência 25).
 */
export function temOpcaoDeSaida(args: readonly string[]): boolean {
  return args.some((a) => /^--out/i.test(a));
}

/** Lança se o vetor de argumentos não for exatamente um dos permitidos. */
export function assertGitReadonly(args: readonly string[]): void {
  if (temOpcaoDeSaida(args)) throw new GitNaoPermitidoError(args);
  const ok = PERMITIDOS.some((p) => p.length === args.length && p.every((x, i) => x === args[i]));
  if (!ok) throw new GitNaoPermitidoError(args);
}

/**
 * Executa um git permitido dentro de `cwd` (via `git -C`), sem shell.
 * `GIT_OPTIONAL_LOCKS=0` impede que `status` tente gravar locks opcionais.
 */
export async function gitReadonly(cwd: string, args: readonly string[], timeoutMs = 60_000): Promise<string> {
  return (await gitReadonlyBuffer(cwd, args, timeoutMs)).toString('utf8');
}

/**
 * Igual a `gitReadonly`, mas devolve os bytes exatos. Necessário para `diff --binary`: decodificar
 * como UTF-8 corromperia o patch de arquivos binários.
 */
export async function gitReadonlyBuffer(cwd: string, args: readonly string[], timeoutMs = 60_000): Promise<Buffer> {
  assertGitReadonly(args); // dentro de função async: vira rejeição, não throw síncrono
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 256 * 1024 * 1024,
        encoding: 'buffer',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`git ${args.join(' ')} falhou em ${cwd}: ${stderr.toString('utf8').trim() || err.message}`));
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}
