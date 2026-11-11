import { randomBytes } from 'node:crypto';
import { link, mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises';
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

type LeituraLock = { estado: 'ausente' } | { estado: 'ok'; lock: Lock } | { estado: 'ilegivel'; mtimeMs: number };

/** Uma leitura crua: separa "não existe" de "existe mas não é JSON de lock" (vazio, parcial, lixo). */
async function lerUmaVez(caminho: string): Promise<LeituraLock> {
  try {
    const texto = await readFile(caminho, 'utf8');
    const lock = JSON.parse(texto) as Lock;
    if (typeof lock?.pid !== 'number' || typeof lock.since !== 'string') throw new Error('formato');
    return { estado: 'ok', lock };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { estado: 'ausente' };
    const mtimeMs = await stat(caminho).then((st) => st.mtimeMs, () => -1);
    return mtimeMs < 0 ? { estado: 'ausente' } : { estado: 'ilegivel', mtimeMs };
  }
}

/** Releitura tolerante (pendência 8): arquivo ilegível é relido algumas vezes antes de ser considerado corrompido. */
const RELEITURAS = 20;
const ESPERA_RELEITURA_MS = 5;
/** Lock ilegível só vira "órfão" depois de parado por mais que isso (nunca por uma leitura infeliz). */
const IDADE_CORROMPIDO_MS = 5_000;

async function lerComTolerancia(caminho: string): Promise<LeituraLock> {
  let ultima: LeituraLock = await lerUmaVez(caminho);
  for (let i = 0; i < RELEITURAS && ultima.estado === 'ilegivel'; i++) {
    await new Promise((r) => setTimeout(r, ESPERA_RELEITURA_MS));
    ultima = await lerUmaVez(caminho);
  }
  return ultima;
}

export async function lerLock(stateDir: string, nome: string): Promise<Lock | undefined> {
  const l = await lerComTolerancia(caminhoLock(stateDir, nome));
  return l.estado === 'ok' ? l.lock : undefined;
}

/**
 * Publica o lock de forma atômica e exclusiva: o conteúdo completo é escrito num temporário e publicado
 * com `link` (falha com EEXIST se já existir). Nenhum leitor vê o arquivo vazio ou pela metade.
 * Se o sistema de arquivos não suportar hard link, cai para `wx` (menos forte, mas a leitura é tolerante).
 */
const TRANSITORIOS = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Repete uma operação de arquivo em erros transitórios do Windows (antivírus/indexador/leitor com o arquivo aberto). */
async function comRetentativa<T>(op: () => Promise<T>, tentativas = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!code || !TRANSITORIOS.has(code) || i >= tentativas) throw e;
      await new Promise((r) => setTimeout(r, 5 * (i + 1)));
    }
  }
}

async function publicar(caminho: string, lock: Lock): Promise<'ok' | 'existe'> {
  const tmp = `${caminho}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  try {
    await comRetentativa(() => link(tmp, caminho));
    return 'ok';
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return 'existe';
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES' && code !== 'ENOSYS' && code !== 'ENOTSUP' && code !== 'EXDEV') throw e;
    try {
      const h = await open(caminho, 'wx');
      await h.writeFile(JSON.stringify(lock, null, 2) + '\n', 'utf8');
      await h.close();
      return 'ok';
    } catch (e2) {
      if ((e2 as NodeJS.ErrnoException).code === 'EEXIST') return 'existe';
      throw e2;
    }
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** Voltas seguidas de "existia e foi liberado antes da leitura" toleradas antes de devolver "ocupado" (cada volta pausa 2–20 ms). */
const MAX_VOLTAS_LIBERADO = 40;

/**
 * Tenta adquirir o lock de forma exclusiva. Se o lock existente for órfão, remove-o (só se ainda for o MESMO
 * órfão que foi examinado) e tenta de novo. Não bloqueia: se outro processo tem o lock vivo, devolve o dono.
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

  let dono: Lock | undefined;
  let ausentes = 0;
  for (let tentativa = 0; tentativa < 3; ) {
    if ((await publicar(caminho, novo)) === 'ok') return { ok: true, lock: novo };
    const atual = await lerComTolerancia(caminho);
    if (atual.estado === 'ausente') {
      // Existia (EEXIST) e foi liberado antes da leitura: sob disputa isso se repete. Não consome as 3 tentativas de
      // órfão/ilegível; tenta de novo com uma pausa curta (pendência 30: antes, 3 voltas seguidas lançavam).
      if (++ausentes > MAX_VOLTAS_LIBERADO) break;
      await new Promise((r) => setTimeout(r, Math.min(2 * ausentes, 20)));
      continue;
    }
    tentativa++;
    if (atual.estado === 'ok') {
      dono = atual.lock;
      if (!lockOrfao(atual.lock)) return { ok: false, dono: atual.lock };
      // órfão: só remove se o arquivo ainda for o mesmo órfão (outro processo pode já ter assumido)
      const de_novo = await lerUmaVez(caminho);
      if (de_novo.estado === 'ok' && de_novo.lock.pid === atual.lock.pid && de_novo.lock.since === atual.lock.since) {
        await comRetentativa(() => unlink(caminho)).catch(() => undefined);
      }
      continue;
    }
    // ilegível mesmo depois das releituras: só é lixo se estiver parado há tempo; senão tratamos como ocupado
    dono = { nome, pid: 0, taskId: null, since: new Date().toISOString(), ttlMs: TTL_PADRAO_MS };
    if (Date.now() - atual.mtimeMs < IDADE_CORROMPIDO_MS) return { ok: false, dono };
    await comRetentativa(() => unlink(caminho)).catch(() => undefined);
  }
  // Disputa que não acaba (o lock aparece e some a cada tentativa): é ocupado, não erro. Dono desconhecido (pid 0),
  // o mesmo marcador do arquivo ilegível: o chamador trata como ocupado e tenta de novo depois.
  return { ok: false, dono: dono ?? { nome, pid: 0, taskId: null, since: new Date().toISOString(), ttlMs: TTL_PADRAO_MS } };
}

/**
 * Libera o lock somente se ele pertence a este processo (ou ao pid informado) e, quando `taskId` é informado,
 * a essa tarefa. Com o scheduler, várias tarefas rodam no MESMO processo: só o pid não basta para saber o dono.
 */
export async function liberarLock(stateDir: string, nome: string, pid: number = process.pid, taskId?: string): Promise<boolean> {
  const atual = await lerLock(stateDir, nome);
  if (!atual || atual.pid !== pid) return false;
  if (taskId !== undefined && atual.taskId !== taskId) return false;
  await comRetentativa(() => unlink(caminhoLock(stateDir, nome))).catch(() => undefined);
  return true;
}
