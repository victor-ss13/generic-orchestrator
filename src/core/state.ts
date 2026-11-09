import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const BOM_RE = new RegExp('^' + String.fromCharCode(0xfeff));

/** Estados da tarefa (01 §4). `needs_user` é o estado de recuperação após interrupção. */
export type EstadoTarefa =
  | 'queued'
  | 'classifying'
  | 'waiting_lane'
  | 'planning'
  | 'developing'
  | 'reviewing'
  | 'testing'
  | 'done'
  | 'blocked'
  | 'failed'
  | 'cancelled'
  | 'needs_user';

/** Estados em que um processo de agente pode estar rodando (podem ser órfãos após crash). */
export const ESTADOS_ATIVOS: ReadonlySet<EstadoTarefa> = new Set<EstadoTarefa>([
  'classifying',
  'waiting_lane',
  'planning',
  'developing',
  'reviewing',
  'testing',
]);

/** Estados que encerram o acompanhamento do `logs --follow`. */
export const ESTADOS_FINAIS: ReadonlySet<EstadoTarefa> = new Set<EstadoTarefa>([
  'done',
  'blocked',
  'failed',
  'cancelled',
  'needs_user',
]);

export interface Tarefa {
  id: string;
  createdAt: string;
  updatedAt: string;
  description: string;
  status: EstadoTarefa;
  /** Pista ocupada pela tarefa, se houver. */
  lane: 'claude' | 'antigravity' | null;
  /** PID do processo que está executando a tarefa (para detectar órfãos). */
  pid: number | null;
  /** Motivo de blocked/needs_user/failed, por exemplo `interrupted`. */
  motivo: string | null;
}

export interface Evento {
  at: string;
  event: string;
  [campo: string]: unknown;
}

/** Caminho de `runs/<id>/` dentro do stateDir. */
export function pastaTarefa(stateDir: string, id: string): string {
  return join(stateDir, 'runs', id);
}

/**
 * Escrita atômica: grava em arquivo temporário e renomeia por cima.
 * Um crash no meio nunca deixa o arquivo principal truncado.
 */
export async function escreverAtomico(caminho: string, texto: string): Promise<void> {
  await mkdir(join(caminho, '..'), { recursive: true });
  const tmp = `${caminho}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, texto, 'utf8');
  try {
    await rename(tmp, caminho);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

export async function lerJson<T>(caminho: string): Promise<T | undefined> {
  try {
    return JSON.parse((await readFile(caminho, 'utf8')).replace(BOM_RE, '')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Gera id no formato da 02 §4: AAAAMMDD-HHmm-xxxx (4 caracteres hex). */
export function gerarIdTarefa(agora: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const data = `${agora.getFullYear()}${p(agora.getMonth() + 1)}${p(agora.getDate())}`;
  const hora = `${p(agora.getHours())}${p(agora.getMinutes())}`;
  return `${data}-${hora}-${randomBytes(2).toString('hex')}`;
}

/** Acrescenta um evento ao events.jsonl (append-only: uma linha JSON por evento). */
export async function registrarEvento(
  stateDir: string,
  id: string,
  evento: { event: string; [campo: string]: unknown },
): Promise<Evento> {
  const completo: Evento = { at: new Date().toISOString(), ...evento };
  const pasta = pastaTarefa(stateDir, id);
  await mkdir(pasta, { recursive: true });
  await appendFile(join(pasta, 'events.jsonl'), JSON.stringify(completo) + '\n', 'utf8');
  return completo;
}

/** Lê os eventos, pulando linhas malformadas (um crash pode deixar a última linha incompleta). */
export async function lerEventos(stateDir: string, id: string): Promise<Evento[]> {
  let texto: string;
  try {
    texto = await readFile(join(pastaTarefa(stateDir, id), 'events.jsonl'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const eventos: Evento[] = [];
  for (const linha of texto.split('\n')) {
    if (!linha.trim()) continue;
    try {
      eventos.push(JSON.parse(linha) as Evento);
    } catch {
      // linha incompleta: ignorada
    }
  }
  return eventos;
}

export async function criarTarefa(stateDir: string, descricao: string, agora: Date = new Date()): Promise<Tarefa> {
  const iso = agora.toISOString();
  const tarefa: Tarefa = {
    id: gerarIdTarefa(agora),
    createdAt: iso,
    updatedAt: iso,
    description: descricao,
    status: 'queued',
    lane: null,
    pid: null,
    motivo: null,
  };
  await escreverAtomico(join(pastaTarefa(stateDir, tarefa.id), 'task.json'), JSON.stringify(tarefa, null, 2) + '\n');
  await registrarEvento(stateDir, tarefa.id, { event: 'task_created' });
  return tarefa;
}

export async function lerTarefa(stateDir: string, id: string): Promise<Tarefa | undefined> {
  return lerJson<Tarefa>(join(pastaTarefa(stateDir, id), 'task.json'));
}

/**
 * Atualiza a tarefa (leitura, merge e escrita atômica) e registra um evento opcional.
 * Um estado ausente vira erro, para não criar tarefas fantasmas.
 */
export async function atualizarTarefa(
  stateDir: string,
  id: string,
  patch: Partial<Omit<Tarefa, 'id' | 'createdAt'>>,
  evento?: string,
): Promise<Tarefa> {
  const atual = await lerTarefa(stateDir, id);
  if (!atual) throw new Error(`tarefa ${id} não encontrada`);
  const nova: Tarefa = { ...atual, ...patch, updatedAt: new Date().toISOString() };
  await escreverAtomico(join(pastaTarefa(stateDir, id), 'task.json'), JSON.stringify(nova, null, 2) + '\n');
  if (evento) await registrarEvento(stateDir, id, { event: evento, status: nova.status });
  return nova;
}

/** Lista as tarefas em `runs/`, da mais recente para a mais antiga. Ignora pastas sem task.json válido. */
export async function listarTarefas(stateDir: string): Promise<Tarefa[]> {
  let nomes: string[];
  try {
    nomes = await readdir(join(stateDir, 'runs'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const tarefas: Tarefa[] = [];
  for (const nome of nomes) {
    const t = await lerTarefa(stateDir, nome).catch(() => undefined);
    if (t) tarefas.push(t);
  }
  return tarefas.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
