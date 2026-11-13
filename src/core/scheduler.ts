import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import { cooldownAtivo, lerPistas, liberarPista, ocuparPista } from './lanes.js';
import { adquirirLock, lerLock, liberarLock, lockOrfao, processoVivo } from './locks.js';
import { esperarPadrao, type DepsPipeline } from './pipeline.js';
import { recuperarInterrompidas } from './recovery.js';
import { resolverRota } from './router.js';
import { classificarERotear, continuarTarefa, limitesDoRun, planDiffDoRun, UsoInvalido, validacaoDoRun, validarOpcoesRun, type OpcoesRun } from './run.js';
import {
  atualizarTarefa,
  criarTarefa,
  lerTarefa,
  listarTarefas,
  registrarEvento,
  type Tarefa,
} from './state.js';

/**
 * Fila e despacho (M8). Um scheduler por workspace (lock `scheduler`), em primeiro plano:
 * - no máximo 1 tarefa por pista; as duas pistas rodam em paralelo (cada tarefa é uma promessa independente);
 * - respeita cooldown, worktree limpa e pista ocupada (via `ocuparPista`) e locks de recurso (via pipeline);
 * - o motivo de espera fica na tarefa (`waiting_lane`/`waiting_lock`) e aparece em `orchestra status`.
 * A classificação é feita pelo scheduler, uma tarefa por vez (não ocupa pista).
 */

const NOME_LOCK_SCHEDULER = 'scheduler';
const UM_ANO_MS = 365 * 24 * 60 * 60 * 1000;
export const ARQUIVO_PARAR = 'scheduler.stop';

export interface OpcoesScheduler {
  cfg: ResolvedConfig;
  /** Providers e esperas; o `signal` é do scheduler (não passe um). */
  deps: Omit<DepsPipeline, 'signal'>;
  /** Intervalo entre rodadas de despacho. */
  intervaloMs?: number;
  /** Termina sozinho quando não há mais nada na fila nem rodando (útil em scripts e testes). */
  drenar?: boolean;
}

/** `orchestra queue add`: cria a tarefa na fila (status `queued`); o scheduler classifica e despacha. */
export async function adicionarNaFila(cfg: ResolvedConfig, opts: OpcoesRun): Promise<Tarefa> {
  validarOpcoesRun(cfg, opts);
  const t = await criarTarefa(cfg.stateDir, opts.descricao);
  return atualizarTarefa(
    cfg.stateDir,
    t.id,
    {
      fila: true,
      authorizations: [...new Set(opts.authorize ?? [])],
      forcedTier: opts.tier ?? null,
      wait: false,
      dryRun: false,
      ...limitesDoRun(opts),
      ...validacaoDoRun(opts),
      ...planDiffDoRun(opts),
      ...(opts.repos && opts.repos.length > 0 ? { repos: [...new Set(opts.repos)], reposOrigem: 'usuario' as const } : {}),
    },
    'queued_by_user',
  );
}

/** `orchestra queue cancel <id>`: só tarefas sem processo vivo. Libera a pista que a tarefa segura (a worktree não é tocada). */
export async function cancelarTarefa(cfg: ResolvedConfig, id: string): Promise<Tarefa> {
  await recuperarInterrompidas(cfg);
  const t = await lerTarefa(cfg.stateDir, id);
  if (!t) throw new UsoInvalido(`tarefa ${id} não encontrada`);
  if (t.status === 'done' || t.status === 'cancelled') throw new UsoInvalido(`tarefa ${id} já terminou (${t.status})`);
  if (t.pid !== null && t.pid !== process.pid && processoVivo(t.pid)) {
    throw new UsoInvalido(`tarefa ${id} está em execução (pid ${t.pid}); pare o scheduler (queue stop) ou use Ctrl+C`);
  }
  const lane = t.route?.lane;
  if (lane) {
    const estado = (await lerPistas(cfg)).lanes[lane];
    if (estado.status === 'busy' && estado.taskId === id) await liberarPista(cfg, lane);
  }
  return atualizarTarefa(cfg.stateDir, id, { status: 'cancelled', motivo: 'cancelled_by_user', pid: null }, 'cancelled');
}

/** `orchestra queue stop`: pede ao scheduler em execução que encerre (ele lê o arquivo a cada rodada). */
export async function pedirParada(cfg: Pick<ResolvedConfig, 'stateDir'>): Promise<boolean> {
  const lock = await lerLock(cfg.stateDir, NOME_LOCK_SCHEDULER);
  if (!lock || lockOrfao(lock)) return false;
  await writeFile(join(cfg.stateDir, ARQUIVO_PARAR), new Date().toISOString(), 'utf8');
  return true;
}

const ESPERANDO = new Set(['queued', 'waiting_lane', 'waiting_lock']);

export class Scheduler {
  private readonly ac = new AbortController();
  private readonly rodando = new Map<string, Promise<void>>();
  private classificando: Promise<void> | undefined;
  private parar = false;
  private iniciado = false;
  private resolverFim!: () => void;
  private readonly terminado = new Promise<void>((r) => (this.resolverFim = r));

  constructor(private readonly o: OpcoesScheduler) {}

  private get cfg(): ResolvedConfig {
    return this.o.cfg;
  }

  private get deps(): DepsPipeline {
    return { ...this.o.deps, signal: this.ac.signal };
  }

  /** Ids das tarefas que este scheduler está executando agora. */
  get emExecucao(): string[] {
    return [...this.rodando.keys()];
  }

  /**
   * Encerramento limpo (SIGINT/SIGTERM ou programático): para de despachar, cancela as chamadas em curso
   * (mata a árvore de processos das CLIs), espera as tarefas se marcarem `needs_user: interrupted`
   * e libera o lock do scheduler. As pistas continuam com as tarefas (`lane release`).
   */
  async shutdown(): Promise<void> {
    this.parar = true;
    this.ac.abort();
    if (!this.iniciado) this.resolverFim();
    await this.terminado;
  }

  async executar(): Promise<void> {
    const lock = await adquirirLock(this.cfg.stateDir, NOME_LOCK_SCHEDULER, { ttlMs: UM_ANO_MS });
    if (!lock.ok) throw new UsoInvalido(`já existe um scheduler ativo neste workspace (pid ${lock.dono.pid})`);
    this.iniciado = true;
    try {
      await rm(join(this.cfg.stateDir, ARQUIVO_PARAR), { force: true });
      await recuperarInterrompidas(this.cfg);
      const intervalo = this.o.intervaloMs ?? 1000;
      while (!this.parar) {
        if (existsSync(join(this.cfg.stateDir, ARQUIVO_PARAR))) {
          await rm(join(this.cfg.stateDir, ARQUIVO_PARAR), { force: true });
          break;
        }
        const pendentes = await this.rodada();
        if (this.o.drenar && pendentes === 0 && this.rodando.size === 0 && !this.classificando) break;
        await esperarPadrao(intervalo, this.ac.signal);
      }
    } finally {
      this.parar = true;
      this.ac.abort(); // sair do laço (stop/drain) também cancela o que ainda estiver rodando
      await Promise.allSettled([...this.rodando.values(), this.classificando]);
      await liberarLock(this.cfg.stateDir, NOME_LOCK_SCHEDULER);
      this.resolverFim();
    }
  }

  /** Uma rodada de despacho. Devolve quantas tarefas da fila ainda esperam (ou classificam). */
  private async rodada(): Promise<number> {
    const todas = (await listarTarefas(this.cfg.stateDir)).filter((t) => t.fila).reverse(); // mais antigas primeiro
    let pendentes = 0;
    for (const t of todas) {
      if (this.parar) break;
      if (this.rodando.has(t.id)) continue;
      const ativaEmOutroProcesso = t.pid !== null && t.pid !== process.pid && processoVivo(t.pid);
      if (t.status === 'classifying' && this.classificando) {
        pendentes++;
        continue;
      }
      if (!ESPERANDO.has(t.status) || ativaEmOutroProcesso) continue;
      pendentes++;

      if (!t.route) {
        if (!this.classificando) this.iniciarClassificacao(t);
        continue;
      }
      const lane = t.route.lane;

      if (t.status === 'waiting_lock') {
        // Já segura a pista; só volta a tentar quando todos os locks de que precisa estiverem livres.
        if (await this.locksLivres(t)) this.disparar(t);
        continue;
      }

      // Tarefa parada por cota na pista de origem (cooldown) cujo fallback já pode rodar: despacha agora.
      if (await this.fallbackPossivel(t)) {
        this.disparar(t);
        continue;
      }

      const r = await ocuparPista(this.cfg, lane, t.id, { permitirWorktreeSuja: t.trabalhoIniciado === true, agora: this.deps.agora ? this.deps.agora() : Date.now() });
      if (!r.ok) {
        await this.marcarEspera(t, r.motivo);
        continue;
      }
      this.disparar(t);
    }
    return pendentes;
  }

  /** Segura a pista de origem em cooldown, tem fallback de cota e a pista do fallback está livre e fora de cooldown. */
  private async fallbackPossivel(t: Tarefa): Promise<boolean> {
    const rota = t.route;
    if (!rota || rota.fallbackUsed) return false;
    const fb = resolverRota(this.cfg, rota.tier).fallback;
    if (!fb || !fb.on.includes('quota')) return false;
    const agora = this.deps.agora ? this.deps.agora() : Date.now();
    const pistas = (await lerPistas(this.cfg)).lanes;
    const propria = pistas[rota.lane];
    if (!(propria.status === 'busy' && propria.taskId === t.id && cooldownAtivo(propria, agora))) return false;
    const destino = pistas[fb.provider];
    return destino.status === 'idle' && !cooldownAtivo(destino, agora);
  }

  private async locksLivres(t: Tarefa): Promise<boolean> {
    for (const nome of t.locksNecessarios ?? []) {
      const l = await lerLock(this.cfg.stateDir, nome);
      if (l && !lockOrfao(l) && !(l.taskId === t.id && l.pid === process.pid)) return false;
    }
    return true;
  }

  /** Grava o motivo da espera só quando muda (evita um evento por rodada). */
  private async marcarEspera(t: Tarefa, motivo: string): Promise<void> {
    if (t.status === 'waiting_lane' && t.motivo === motivo) return;
    await atualizarTarefa(this.cfg.stateDir, t.id, { status: 'waiting_lane', motivo, pid: null, lane: null }, 'waiting_lane');
    await registrarEvento(this.cfg.stateDir, t.id, { event: 'waiting_reason', motivo });
  }

  private iniciarClassificacao(t: Tarefa): void {
    this.classificando = (async () => {
      try {
        await atualizarTarefa(this.cfg.stateDir, t.id, { pid: process.pid });
        const r = await classificarERotear(this.cfg, t.id, this.deps);
        if (r.route) {
          await atualizarTarefa(this.cfg.stateDir, t.id, { status: 'queued', pid: null });
          await registrarEvento(this.cfg.stateDir, t.id, { event: 'routed', tier: r.route.tier, model: r.route.model, lane: r.route.lane, repos: r.repos });
        }
      } catch (e) {
        await registrarEvento(this.cfg.stateDir, t.id, { event: 'classify_error', mensagem: (e as Error).message }).catch(() => undefined);
        await atualizarTarefa(this.cfg.stateDir, t.id, { status: 'failed', motivo: 'classify_error', pid: null }).catch(() => undefined);
      } finally {
        this.classificando = undefined;
      }
    })();
  }

  private disparar(t: Tarefa): void {
    const p = continuarTarefa(this.cfg, t.id, this.deps)
      .then(() => undefined)
      .catch(async (e: Error) => {
        await registrarEvento(this.cfg.stateDir, t.id, { event: 'internal_error', mensagem: e.message }).catch(() => undefined);
        await atualizarTarefa(this.cfg.stateDir, t.id, { status: 'failed', motivo: 'internal_error', pid: null }).catch(() => undefined);
      })
      .finally(() => {
        this.rodando.delete(t.id);
      });
    this.rodando.set(t.id, p);
  }
}
