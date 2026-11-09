import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

/** Lock de recurso em `<stateDir>/locks/<nome>.lock` (01 §7, 02 §4). */
export interface Lock {
  nome: string;
  pid: number;
  taskId: string | null;
  since: string;
  ttlMs: number;
}

export type ResultadoLock = { ok: true; lock: Lock } | { ok: false; dono: Lock };

export const TTL_PADRAO_MS = 30 * 60 * 1000;

/**
 * Verdadeiro se o processo existe. `EPERM` conta como vivo (o processo existe, sem permissão de sinal).
 */
export function processoVivo(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Lock órfão: o dono morreu, ou o TTL venceu. */
export function lockOrfao(lock: Lock, agora: number = Date.now()): boolean {
  const venceu = Date.parse(lock.since) + lock.ttlMs < agora;
  return venceu || !processoVivo(lock.pid);
}

/**
 * Nome do arquivo do lock. Nomes de recurso como `migrations:backend` têm `:`, que no Windows
 * criaria um fluxo alternativo de dados (NTFS) em vez de um arquivo. Tudo fora de [A-Za-z0-9._-] vira `_`.
 */
export function nomeArquivoLock(nome: string): string {
  return `${nome.replace(/[^A-Za-z0-9._-]/g, '_')}.lock`;
}

function caminhoLock(stateDir: string, nome: string): string {
  return join(stateDir, 'locks', nomeArquivoLock(nome));
}

export async function lerLock(stateDir: string, nome: string): Promise<Lock | undefined> {
  try {
    const texto = await readFile(caminhoLock(stateDir, nome), 'utf8');
    return JSON.parse(texto) as Lock;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return undefined; // lock corrompido: tratado como ausente e removido se for órfão
  }
}

/**
 * Tenta adquirir o lock de forma exclusiva (criação com `wx`). Se o lock existente for órfão,
 * remove-o e tenta uma vez mais. Não bloqueia: se outro processo tem o lock vivo, devolve o dono.
 */
export async function adquirirLock(
  stateDir: string,
  nome: string,
  opts: { taskId?: string | null; ttlMs?: number } = {},
): Promise<ResultadoLock> {
  const caminho = caminhoLock(stateDir, nome);
  await mkdir(join(stateDir, 'locks'), { recursive: true });
  const novo: Lock = {
    nome,
    pid: process.pid,
    taskId: opts.taskId ?? null,
    since: new Date().toISOString(),
    ttlMs: opts.ttlMs ?? TTL_PADRAO_MS,
  };

  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const h = await open(caminho, 'wx');
      await h.writeFile(JSON.stringify(novo, null, 2) + '\n', 'utf8');
      await h.close();
      return { ok: true, lock: novo };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const atual = await lerLock(stateDir, nome);
      if (atual && !lockOrfao(atual)) return { ok: false, dono: atual };
      // órfão (ou corrompido): remove e tenta de novo
      await unlink(caminho).catch(() => undefined);
    }
  }
  const dono = await lerLock(stateDir, nome);
  if (!dono) throw new Error(`não foi possível adquirir o lock ${nome}`);
  return { ok: false, dono };
}

/** Libera o lock somente se ele pertence a este processo (ou ao pid informado). */
export async function liberarLock(stateDir: string, nome: string, pid: number = process.pid): Promise<boolean> {
  const atual = await lerLock(stateDir, nome);
  if (!atual || atual.pid !== pid) return false;
  await unlink(caminhoLock(stateDir, nome)).catch(() => undefined);
  return true;
}
