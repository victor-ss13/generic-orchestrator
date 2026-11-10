import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import { gitReadonly } from '../git/git.js';
import { PROVIDERS, type ProviderId } from '../config/schema.js';
import { adquirirLock, liberarLock } from './locks.js';
import { escreverAtomico, lerJson } from './state.js';

export interface EstadoPista {
  status: 'idle' | 'busy';
  taskId: string | null;
  since: string | null;
  cooldownUntil: string | null;
  /** Por que a pista está em cooldown (ex.: "quota: reset extraído da mensagem"). */
  cooldownMotivo?: string | null;
}

/** Cooldown ativo da pista no instante `agoraMs`, ou undefined. */
export function cooldownAtivo(estado: Pick<EstadoPista, 'cooldownUntil'>, agoraMs: number = Date.now()): Date | undefined {
  if (!estado.cooldownUntil) return undefined;
  const t = Date.parse(estado.cooldownUntil);
  return !Number.isNaN(t) && t > agoraMs ? new Date(t) : undefined;
}

export interface EstadoPistas {
  version: 1;
  lanes: Record<ProviderId, EstadoPista>;
}

const PISTA_LIVRE: EstadoPista = { status: 'idle', taskId: null, since: null, cooldownUntil: null };
const NOME_LOCK = 'lanes';

/**
 * O lock do lanes.json é curto (ler, decidir, gravar), mas com o scheduler várias tarefas disputam no mesmo
 * processo ou em processos diferentes: em vez de falhar na primeira recusa, tenta por até ~5 s.
 */
async function adquirirLockDasPistas(stateDir: string, taskId?: string): ReturnType<typeof adquirirLock> {
  const opts = taskId === undefined ? {} : { taskId };
  let r = await adquirirLock(stateDir, NOME_LOCK, opts);
  for (let i = 0; !r.ok && i < 250; i++) {
    await new Promise((res) => setTimeout(res, 10 + Math.floor(Math.random() * 10)));
    r = await adquirirLock(stateDir, NOME_LOCK, opts);
  }
  return r;
}

export function caminhoLanes(cfg: Pick<ResolvedConfig, 'stateDir'>): string {
  return join(cfg.stateDir, 'lanes.json');
}

/** Lê lanes.json. Se não existir, todas as pistas estão livres. */
export async function lerPistas(cfg: Pick<ResolvedConfig, 'stateDir'>): Promise<EstadoPistas> {
  const lido = await lerJson<EstadoPistas>(caminhoLanes(cfg));
  const base: EstadoPistas = { version: 1, lanes: { claude: { ...PISTA_LIVRE }, antigravity: { ...PISTA_LIVRE } } };
  if (!lido?.lanes) return base;
  for (const p of PROVIDERS) base.lanes[p] = { ...PISTA_LIVRE, ...lido.lanes[p] };
  return base;
}

async function escreverPistas(cfg: Pick<ResolvedConfig, 'stateDir'>, estado: EstadoPistas): Promise<void> {
  await escreverAtomico(caminhoLanes(cfg), JSON.stringify(estado, null, 2) + '\n');
}

/** Worktrees de uma pista, em todos os repos lógicos (01 §2). */
export function worktreesDaPista(cfg: Pick<ResolvedConfig, 'repos'>, lane: ProviderId): Array<{ repo: string; path: string }> {
  return Object.values(cfg.repos).map((r) => ({ repo: r.name, path: r.worktrees[lane] }));
}

export interface SituacaoWorktree {
  repo: string;
  path: string;
  /** Alterações não commitadas (linhas do `git status --porcelain`). */
  alteracoes: string[];
  erro?: string;
}

/**
 * Verifica as worktrees de uma pista com git somente leitura (D10: a pista exige worktree limpa).
 * Nunca escreve nem altera nada.
 */
export async function verificarWorktrees(cfg: Pick<ResolvedConfig, 'repos'>, lane: ProviderId): Promise<SituacaoWorktree[]> {
  const out: SituacaoWorktree[] = [];
  for (const { repo, path } of worktreesDaPista(cfg, lane)) {
    try {
      const texto = await gitReadonly(path, ['status', '--porcelain']);
      out.push({ repo, path, alteracoes: texto.split(/\r?\n/).filter((l) => l.trim() !== '') });
    } catch (e) {
      out.push({ repo, path, alteracoes: [], erro: (e as Error).message });
    }
  }
  return out;
}

export interface SituacaoBranch {
  repo: string;
  path: string;
  esperada: string;
  atual: string | null;
  erro?: string;
}

/**
 * Confere (somente leitura, `git rev-parse --abbrev-ref HEAD`) se as worktrees da pista estão na branch esperada
 * (`laneBranches`). Sem `laneBranches` configurada, não há o que conferir. Devolve só as divergentes.
 */
export async function verificarBranches(cfg: Pick<ResolvedConfig, 'repos' | 'laneBranches'>, lane: ProviderId): Promise<SituacaoBranch[]> {
  const esperada = cfg.laneBranches?.[lane];
  if (!esperada) return [];
  const ruins: SituacaoBranch[] = [];
  for (const { repo, path } of worktreesDaPista(cfg, lane)) {
    try {
      const atual = (await gitReadonly(path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      if (atual !== esperada) ruins.push({ repo, path, esperada, atual });
    } catch (e) {
      ruins.push({ repo, path, esperada, atual: null, erro: (e as Error).message });
    }
  }
  return ruins;
}

export type ResultadoOcupar = { ok: true; estado: EstadoPista } | { ok: false; motivo: string };

/**
 * Ocupa uma pista para uma tarefa. Recusa se estiver ocupada, em cooldown, se alguma worktree
 * estiver suja ou inacessível. A atualização de lanes.json é feita sob o lock `lanes`.
 */
export async function ocuparPista(
  cfg: ResolvedConfig,
  lane: ProviderId,
  taskId: string,
  opts: { permitirWorktreeSuja?: boolean; /** relógio injetável (ms) */ agora?: number } = {},
): Promise<ResultadoOcupar> {
  const lock = await adquirirLockDasPistas(cfg.stateDir, taskId);
  if (!lock.ok) return { ok: false, motivo: `estado das pistas em uso por outro processo (pid ${lock.dono.pid})` };
  try {
    const estado = await lerPistas(cfg);
    const atual = estado.lanes[lane];
    // Reentrante: a tarefa que já segura a pista (retomada após cooldown, por exemplo) a "ocupa" de novo.
    const propria = atual.status === 'busy' && atual.taskId === taskId;
    if (atual.status === 'busy' && !propria) return { ok: false, motivo: `pista ${lane} ocupada pela tarefa ${atual.taskId}` };
    const cd = cooldownAtivo(atual, opts.agora ?? Date.now());
    if (cd) {
      const porque = atual.cooldownMotivo ? ` (${atual.cooldownMotivo})` : '';
      return { ok: false, motivo: `pista ${lane} em cooldown até ${cd.toISOString()}${porque}` };
    }
    if (propria) return { ok: true, estado: atual };

    // `permitirWorktreeSuja`: retomada de uma tarefa que já tem alterações próprias na worktree (resume).
    const situacao = await verificarWorktrees(cfg, lane);
    const problemas = situacao.filter((s) => s.erro || (!opts.permitirWorktreeSuja && s.alteracoes.length > 0));
    if (problemas.length > 0) {
      const detalhe = problemas
        .map((p) => (p.erro ? `${p.repo} (inacessível)` : `${p.repo} (${p.alteracoes.length} alteração(ões))`))
        .join(', ');
      return { ok: false, motivo: `worktree da pista ${lane} não está limpa: ${detalhe}` };
    }

    // Pendência 16: branch errada na worktree da pista = recusa clara, antes de ocupar (nada é alterado).
    const branchesRuins = await verificarBranches(cfg, lane);
    if (branchesRuins.length > 0) {
      const detalhe = branchesRuins
        .map((b) => (b.erro ? `${b.repo} (inacessível)` : `${b.repo} (está em ${b.atual}, esperada ${b.esperada})`))
        .join(', ');
      return { ok: false, motivo: `worktree da pista ${lane} fora da branch esperada: ${detalhe}` };
    }

    const novo: EstadoPista = { status: 'busy', taskId, since: new Date().toISOString(), cooldownUntil: atual.cooldownUntil };
    estado.lanes[lane] = novo;
    await escreverPistas(cfg, estado);
    return { ok: true, estado: novo };
  } finally {
    await liberarLock(cfg.stateDir, NOME_LOCK, lock.lock.pid);
  }
}

/**
 * Libera a pista no lanes.json. NUNCA toca na worktree (as alterações ficam para o usuário revisar).
 * Usado pelo `orchestra lane release` e para destravar após uma interrupção.
 */
export async function liberarPista(cfg: ResolvedConfig, lane: ProviderId): Promise<EstadoPista> {
  const lock = await adquirirLockDasPistas(cfg.stateDir);
  if (!lock.ok) throw new Error(`estado das pistas em uso por outro processo (pid ${lock.dono.pid})`);
  try {
    const estado = await lerPistas(cfg);
    estado.lanes[lane] = { ...PISTA_LIVRE, cooldownUntil: estado.lanes[lane].cooldownUntil, cooldownMotivo: estado.lanes[lane].cooldownMotivo ?? null };
    await escreverPistas(cfg, estado);
    return estado.lanes[lane];
  } finally {
    await liberarLock(cfg.stateDir, NOME_LOCK, lock.lock.pid);
  }
}

/**
 * Define o cooldown de uma pista (ex.: cota esgotada). O scheduler não despacha para ela até expirar.
 * Altera só o lanes.json. A detecção automática por cota/rate-limit é do M9.
 */
export async function definirCooldown(cfg: ResolvedConfig, lane: ProviderId, ate: Date | null, motivo?: string): Promise<EstadoPista> {
  const lock = await adquirirLockDasPistas(cfg.stateDir);
  if (!lock.ok) throw new Error('estado das pistas em uso por outro processo (pid ' + lock.dono.pid + ')');
  try {
    const estado = await lerPistas(cfg);
    estado.lanes[lane] = { ...estado.lanes[lane], cooldownUntil: ate ? ate.toISOString() : null, cooldownMotivo: ate ? (motivo ?? null) : null };
    await escreverPistas(cfg, estado);
    return estado.lanes[lane];
  } finally {
    await liberarLock(cfg.stateDir, NOME_LOCK, lock.lock.pid);
  }
}
