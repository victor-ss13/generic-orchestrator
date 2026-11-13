import type { ModoValidacao } from './validacao.js';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const BOM_RE = new RegExp('^' + String.fromCharCode(0xfeff));

/** Estados da tarefa (01 §4). `needs_user` é o estado de recuperação após interrupção. */
export type EstadoTarefa =
  | 'queued'
  | 'classifying'
  | 'waiting_lane'
  | 'waiting_lock'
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
  'waiting_lock',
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

/** Papéis do pipeline, na ordem em que aparecem (também é o campo `stage` da tarefa). */
export type EtapaPipeline = 'planner' | 'developer' | 'reviewer' | 'tester';

/** Rota efetiva da tarefa (pode mudar por escalada ou fallback de cota). */
export interface RotaTarefa {
  tier: number;
  provider: 'claude' | 'antigravity';
  model: string;
  effort: string | null;
  lane: 'claude' | 'antigravity';
  fallbackUsed: boolean;
}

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
  /** Instruções/detalhe do último desfecho (ex.: como autenticar a CLI), mostrado na mensagem final. */
  detalhe?: string | null;

  // ---- Campos do pipeline (M7). Opcionais: tarefas antigas (M5) não os têm. ----
  /** Repos compartilhados liberados pelo usuário nesta tarefa (`--authorize`). */
  authorizations?: string[];
  forcedTier?: number | null;
  /** Repos lógicos envolvidos (`--repos` do usuário vence a classificação). */
  repos?: string[];
  reposOrigem?: 'usuario' | 'classificacao' | 'todos';
  /** Resultado do classificador, como foi gravado em classification.json. */
  classification?: Record<string, unknown>;
  route?: RotaTarefa;
  /** Iteração corrente (1..maxIterations). */
  iteration?: number;
  /** Próxima etapa a executar (retomada por `resume`). */
  stage?: EtapaPipeline;
  lastStatus?: { review: string | null; test: string | null };
  /** A aprovação do Reviewer ainda vale (nenhuma mudança de produção desde então). */
  reviewValid?: boolean;
  /** Locks de recurso exigidos pelo PLANO (ex.: `migrations:backend`). */
  locksNecessarios?: string[];
  /** Relatórios de iterações anteriores a esta não entram nos handoffs (após fallback de cota). */
  baseRelatorios?: number;
  dryRun?: boolean;
  /** Entrou pela fila (`queue add`): o scheduler despacha. */
  fila?: boolean;
  /** Arquivos previstos no PLANO (seções alterar/criar), normalizados; base do aviso de sobreposição. */
  arquivosPrevistos?: string[];
  /** Os mesmos caminhos como o PLANO os escreveu (caixa original), para exibição e plano × diff (pendência 43). */
  arquivosPrevistosOriginais?: string[];
  /** Plano × diff deste run (`--plan-diff`); ausente = `pipeline.planDiffCheck` da config. Persistido: o `resume` o preserva. */
  planDiffCheck?: 'warn' | 'block' | 'off';
  /** Avisos informativos (sobreposição com outra tarefa ativa). Nunca bloqueiam. */
  avisos?: string[];
  /** Um papel com escrita (Developer/Tester) já rodou: a worktree pode ter alterações da própria tarefa (resume). */
  trabalhoIniciado?: boolean;
  /** O processo fica esperando a pista/lock (`--wait`) em vez de estacionar a tarefa. */
  wait?: boolean;
  usage?: { calls: number; costUsd: number };
  /** Negações de permissão informadas pela CLI (`permission_denials`), para diagnosticar bloqueios. */
  negacoes?: Array<{ iter: number; role: string; tool: string; alvo: string }>;
  /** Pastas dos patches de segurança salvos antes de papéis somente leitura. */
  safetyPatches?: string[];
  /** Chamadas reais por ferramenta neste run (cada tentativa, inclusive reprompts e o classificador). Persistido para o teto. */
  chamadasReais?: { claude: number; antigravity: number };
  /** Limites deste run vindos das flags (`--max-calls`, `--max-tier`); valem junto com os da config (vence o mais restritivo). */
  limitesRun?: { maxCalls?: { claude?: number | undefined; antigravity?: number | undefined }; maxTier?: { claude?: number | undefined; antigravity?: number | undefined } };
  /** Divergência plano × diff do último Developer (ausente/null = sem divergência). */
  planDiff?: PlanDiff | null;
  /** Modo de validação do run (`--validation`); ausente = `full`. Persistido: o `resume` o preserva. */
  validacao?: ModoValidacao;
  /** Última falha de cada papel e quantas vezes seguidas se repetiu pelo mesmo motivo (quebra-loop). */
  falhasConsecutivas?: Partial<Record<'tester' | 'reviewer', { assinatura: string[][]; n: number; iter: number }>>;
}

/**
 * Tarefa estacionada: espera pista ou lock, sem processo vivo. Não é interrupção; `resume` (ou a
 * fila, no M8) a retoma. Também encerra o `logs --follow`, porque ninguém vai escrever novos eventos.
 */
export function tarefaEstacionada(t: Pick<Tarefa, 'status' | 'pid'>): boolean {
  return (t.status === 'waiting_lane' || t.status === 'waiting_lock') && t.pid === null;
}

/** Resultado da comparação plano × diff (pendência 18): previstos no PLANO, alterados na worktree e as diferenças. */
export interface PlanDiff {
  iter: number;
  previstos: string[];
  alterados: string[];
  /** Alterados fora do plano (testes não contam). */
  extras: string[];
  /** Previstos que não foram alterados. */
  faltando: string[];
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
/** Erros transitórios do Windows quando outro processo (antivírus, indexador, leitor) segura o arquivo. */
const TRANSITORIOS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const TENTATIVAS_FS = 12;

async function comRetentativa<T>(op: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!code || !TRANSITORIOS.has(code) || i >= TENTATIVAS_FS) throw e;
      await new Promise((r) => setTimeout(r, 10 * (i + 1)));
    }
  }
}

/**
 * Escrita atômica: grava em arquivo temporário e renomeia por cima.
 * Um crash no meio nunca deixa o arquivo principal truncado. O rename é retentado em erros
 * transitórios do Windows (EPERM/EBUSY/EACCES).
 */
export async function escreverAtomico(caminho: string, texto: string): Promise<void> {
  await mkdir(join(caminho, '..'), { recursive: true });
  const tmp = `${caminho}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, texto, 'utf8');
  try {
    await comRetentativa(() => rename(tmp, caminho));
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

export async function lerJson<T>(caminho: string): Promise<T | undefined> {
  try {
    return JSON.parse((await comRetentativa(() => readFile(caminho, 'utf8'))).replace(BOM_RE, '')) as T;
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
const filasDeEscrita = new Map<string, Promise<unknown>>();

/** Serializa as atualizações de uma mesma tarefa dentro do processo (o scheduler e o aviso de sobreposição escrevem em tarefas em execução). */
function emFila<T>(id: string, op: () => Promise<T>): Promise<T> {
  const anterior = filasDeEscrita.get(id) ?? Promise.resolve();
  const atual = anterior.then(op, op);
  filasDeEscrita.set(id, atual.catch(() => undefined));
  return atual;
}

export async function atualizarTarefa(
  stateDir: string,
  id: string,
  patch: Partial<Omit<Tarefa, 'id' | 'createdAt'>>,
  evento?: string,
): Promise<Tarefa> {
  return emFila(id, () => atualizarTarefaSemFila(stateDir, id, patch, evento));
}

async function atualizarTarefaSemFila(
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
