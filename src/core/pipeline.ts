import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import type { Provider, RunResult } from '../providers/provider.js';
import { ferramentasNegadasDoPapel } from '../providers/hardening.js';
import { comandosDoTesterParaTarefa, comandosParaTarefa, comandosRecomendadosParaTarefa } from './comandos.js';
import {
  assinaturaDoReviewer,
  assinaturaDoTester,
  criteriosNaoVerificaveis,
  descreverAssinatura,
  mesmoMotivo,
  tetoDeChamadas,
  tetoDeTier,
} from './limites.js';
import { gravarHandoff, HandoffGrandeDemais, montarHandoff, type PapelPipeline } from './handoff.js';
import { adquirirLock, liberarLock } from './locks.js';
import { calcularBackoffMs, calcularCooldown, formatarDuracao, preencherMensagem } from './cota.js';
import { cooldownAtivo, definirCooldown, lerPistas, liberarPista, ocuparPista } from './lanes.js';
import {
  cortarPlano,
  extrairPlano,
  inconsistenciaAprovacao,
  parseDevReport,
  parseFindings,
  parseStatus,
  planoIndicaMigration,
  criteriosEmAberto,
  type DevReport,
} from './parsers.js';
import { proximoDegrau, resolverRota, rotaDeFallback, type Rota } from './router.js';
import { ROTULOS } from './rotulos.js';
import { salvarPatchDeSeguranca } from './safety-patch.js';
import {
  avaliarEstagio,
  diffSnapshot,
  ehArquivoDeTeste,
  planejarMonitoramento,
  tirarSnapshots,
  type Violacao,
} from './scope-guard.js';
import {
  atualizarTarefa,
  escreverAtomico,
  lerTarefa,
  pastaTarefa,
  registrarEvento,
  type EstadoTarefa,
  type EtapaPipeline,
  type RotaTarefa,
  type Tarefa,
} from './state.js';
import { normalizarCaminhoPrevisto, registrarSobreposicoes } from './overlap.js';
import { arquivosAlteradosDaPista, compararPlanoDiff, prefixosDasWorktrees } from './plano-diff.js';
import { verificarEolDaWorktree } from './eol.js';
import { escreverResumo } from './summary.js';

/** TTL dos locks de recurso de uma tarefa: o dono morto já os torna órfãos; o TTL só cobre pids reaproveitados. */
const TTL_LOCK_RECURSO_MS = 12 * 60 * 60 * 1000;

export interface DepsPipeline {
  providers: Record<ProviderId, Provider>;
  /** Cancelamento (Ctrl+C): vira `needs_user: interrupted`, sem perder o estágio. */
  signal?: AbortSignal;
  /** Espera injetável (testes passam uma função imediata). */
  esperar?: (ms: number) => Promise<void>;
  /** Intervalo de checagem de pista/lock em `--wait`. */
  intervaloEsperaMs?: number;
  /** Substitui o backoff configurado (testes). Sem isso: exponencial com jitter (retries.backoffBaseMs/backoffMaxMs). */
  backoffMs?: (tentativa: number) => number;
  /** Relógio injetável (ms desde a época). Padrão: Date.now. Cooldown e backoff nunca dependem do relógio real nos testes. */
  agora?: () => number;
  /** Fonte do jitter, em [0, 1). Padrão: Math.random. */
  aleatorio?: () => number;
}

export interface Desfecho {
  status: EstadoTarefa;
  motivo: string | null;
  detalhe?: string;
}

const STATUS_DA_ETAPA: Record<EtapaPipeline, EstadoTarefa> = {
  planner: 'planning',
  developer: 'developing',
  reviewer: 'reviewing',
  tester: 'testing',
};

const MODO_DO_PAPEL = { planner: 'plan', reviewer: 'plan', developer: 'edit', tester: 'edit' } as const;
const SOMENTE_LEITURA: ReadonlySet<PapelPipeline> = new Set<PapelPipeline>(['planner', 'reviewer']);
/** Teto de negações de permissão guardadas em task.json (o histórico completo fica em events.jsonl). */
const MAX_NEGACOES_NA_TAREFA = 100;

const NN = (n: number): string => String(n).padStart(2, '0');

export function esperarPadrao(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Rota persistida a partir da rota do roteador. */
export function rotaParaTarefa(r: Rota, fallbackUsed = false): RotaTarefa {
  return { tier: r.tier, provider: r.provider, model: r.model, effort: r.effort, lane: r.lane, fallbackUsed };
}

function paraRota(r: RotaTarefa): Rota {
  return { tier: r.tier, provider: r.provider, model: r.model, effort: (r.effort as Rota['effort']) ?? null, lane: r.lane };
}

/** Texto a partir do rótulo (inclui a linha de status que vem depois dele). Sem rótulo: o texto todo. */
export function desdeRotulo(texto: string, rotulo: string): string {
  const linhas = texto.split(/\r?\n/);
  let dentro = false;
  for (let i = 0; i < linhas.length; i++) {
    if (/^\s*```/.test(linhas[i]!)) dentro = !dentro;
    if (!dentro && linhas[i]!.trim().startsWith(rotulo)) return linhas.slice(i).join('\n').trim() + '\n';
  }
  return texto.trim() + '\n';
}

type TipoRelatorio = 'dev' | 'review' | 'test';

class Pipeline {
  constructor(
    readonly cfg: ResolvedConfig,
    readonly taskId: string,
    readonly deps: DepsPipeline,
  ) {}

  /** Negações de permissão por iteração, nesta execução do pipeline (base do disjuntor). */
  private readonly negacoesPorIteracao = new Map<number, number>();
  /** Último estado da guarda cruzada (para registrar só as mudanças). */
  private estadoGuardaCruzada: 'ativa' | 'desligada' | undefined;

  // ---------------------------------------------------------------- estado

  async ler(): Promise<Tarefa> {
    const t = await lerTarefa(this.cfg.stateDir, this.taskId);
    if (!t) throw new Error(`tarefa ${this.taskId} não encontrada`);
    return t;
  }

  async persistir(patch: Partial<Omit<Tarefa, 'id' | 'createdAt'>>, evento?: { event: string; [k: string]: unknown }): Promise<Tarefa> {
    const t = await atualizarTarefa(this.cfg.stateDir, this.taskId, patch);
    if (evento) await registrarEvento(this.cfg.stateDir, this.taskId, evento);
    return t;
  }

  evento(event: string, campos: Record<string, unknown> = {}): Promise<unknown> {
    return registrarEvento(this.cfg.stateDir, this.taskId, { event, ...campos });
  }

  esperar(ms: number): Promise<void> {
    return this.deps.esperar ? this.deps.esperar(ms) : esperarPadrao(ms, this.deps.signal);
  }

  /** Instante atual segundo o relógio injetável. */
  agoraMs(): number {
    return this.deps.agora ? this.deps.agora() : Date.now();
  }

  /**
   * Põe a pista em cooldown por cota/rate-limit: usa o horário de reset da mensagem (formatos configuráveis)
   * ou `quota.defaultCooldownMin`. Persistido em lanes.json (sobrevive a reinício).
   */
  async entrarEmCooldown(lane: ProviderId, tipo: 'quota' | 'rate-limit', detalhe: string | undefined): Promise<Date> {
    const cd = calcularCooldown(detalhe, this.cfg, new Date(this.agoraMs()));
    await definirCooldown(this.cfg, lane, cd.ate, `${tipo}: ${cd.origem === 'resetAt' ? 'horário de reset da mensagem' : `padrão de ${this.cfg.quota.defaultCooldownMin} min`}`);
    await this.evento('cooldown_started', { lane, tipo, ate: cd.ate.toISOString(), origem: cd.origem });
    return cd.ate;
  }

  get interrompido(): boolean {
    return this.deps.signal?.aborted === true;
  }

  private dirTarefa(): string {
    return pastaTarefa(this.cfg.stateDir, this.taskId);
  }

  private dirIter(n: number): string {
    return join(this.dirTarefa(), `iter-${NN(n)}`);
  }

  // ---------------------------------------------------------------- relatórios

  async lerRelatorio(tipo: TipoRelatorio, n: number): Promise<string | undefined> {
    try {
      return await readFile(join(this.dirIter(n), `${tipo}-report.md`), 'utf8');
    } catch {
      return undefined;
    }
  }

  async ultimoRelatorio(tipo: TipoRelatorio, ate: number, base: number): Promise<{ iter: number; texto: string } | undefined> {
    for (let n = ate; n >= Math.max(1, base); n--) {
      const texto = await this.lerRelatorio(tipo, n);
      if (texto !== undefined) return { iter: n, texto };
    }
    return undefined;
  }

  async lerPlano(): Promise<string | undefined> {
    try {
      return await readFile(join(this.dirTarefa(), 'plan.md'), 'utf8');
    } catch {
      return undefined;
    }
  }

  /** Relatórios recentes (e antigos) que entram no handoff de um papel nesta iteração. */
  async coletarRelatorios(t: Tarefa, papel: PapelPipeline, n: number) {
    const base = t.baseRelatorios ?? 1;
    const escolhidos: Partial<Record<TipoRelatorio, { iter: number; texto: string }>> = {};
    if (papel === 'developer') {
      const [d, r, te] = await Promise.all([
        this.ultimoRelatorio('dev', n - 1, base),
        this.ultimoRelatorio('review', n - 1, base),
        this.ultimoRelatorio('test', n - 1, base),
      ]);
      if (d) escolhidos.dev = d;
      if (r) escolhidos.review = r;
      if (te) escolhidos.test = te;
    } else if (papel === 'reviewer') {
      const [d, r, te] = await Promise.all([
        this.ultimoRelatorio('dev', n, base),
        this.ultimoRelatorio('review', n - 1, base),
        this.ultimoRelatorio('test', n - 1, base),
      ]);
      if (d) escolhidos.dev = d;
      if (r) escolhidos.review = r;
      if (te) escolhidos.test = te;
    } else if (papel === 'tester') {
      const [d, r, te] = await Promise.all([
        this.ultimoRelatorio('dev', n, base),
        this.ultimoRelatorio('review', n, base),
        this.ultimoRelatorio('test', n - 1, base),
      ]);
      if (d) escolhidos.dev = d;
      if (r) escolhidos.review = r;
      if (te) escolhidos.test = te;
    }

    const recentes: { dev?: string; review?: string; test?: string } = {};
    const iterRecentes: { dev?: number; review?: number; test?: number } = {};
    for (const tipo of ['dev', 'review', 'test'] as const) {
      const e = escolhidos[tipo];
      if (e) {
        recentes[tipo] = e.texto;
        iterRecentes[tipo] = e.iter;
      }
    }

    const antigos: string[] = [];
    for (let i = Math.max(1, base); i < n; i++) {
      for (const tipo of ['dev', 'review', 'test'] as const) {
        if (escolhidos[tipo]?.iter === i) continue;
        const texto = await this.lerRelatorio(tipo, i);
        if (texto) antigos.push(`  [iter-${NN(i)} ${tipo}-report]\n${texto}`);
      }
    }
    return { recentes, iterRecentes, antigos };
  }

  // ---------------------------------------------------------------- chamada de papel

  /** Pastas que o papel não pode tocar, para as regras `deny` do Claude (defesa em profundidade). */
  negarCaminhos(t: Tarefa): string[] {
    const lane = t.route!.lane;
    const oposta: ProviderId = lane === 'claude' ? 'antigravity' : 'claude';
    const autorizados = t.authorizations ?? [];
    const out: string[] = [];
    for (const repo of Object.values(this.cfg.repos)) {
      if (this.cfg.access.forbidOppositeSuffix) out.push(repo.worktrees[oposta]);
      if (this.cfg.access.sharedRequiresAuthorization && !autorizados.includes(repo.name)) out.push(repo.shared);
    }
    return out;
  }

  private async outraPistaOciosa(lane: ProviderId): Promise<boolean> {
    const outra: ProviderId = lane === 'claude' ? 'antigravity' : 'claude';
    return (await lerPistas(this.cfg)).lanes[outra].status === 'idle';
  }

  /** Registra (evento + aviso no status) uma mudança do estado da guarda cruzada. */
  private async avisarGuardaCruzada(estado: 'ativa' | 'desligada', motivo: string): Promise<void> {
    if (this.estadoGuardaCruzada === estado) return;
    this.estadoGuardaCruzada = estado;
    await this.evento('cross_lane_guard', { estado, motivo });
    if (estado === 'desligada') {
      const aviso = `Guarda cruzada DESLIGADA: ${motivo}.`;
      const atual = await this.ler();
      if (!(atual.avisos ?? []).includes(aviso)) await this.persistir({ avisos: [...(atual.avisos ?? []), aviso] });
    }
  }

  /** `access.crossLaneGuard` ligada E a outra pista ociosa. Ocupada: desliga com aviso no status. */
  private async guardaCruzadaAtiva(lane: ProviderId): Promise<boolean> {
    if (!this.cfg.access.crossLaneGuard) return false;
    if (await this.outraPistaOciosa(lane)) {
      await this.avisarGuardaCruzada('ativa', 'a outra pista está ociosa: snapshots somente leitura antes e depois de cada chamada');
      return true;
    }
    await this.avisarGuardaCruzada('desligada', 'a outra pista está ocupada por outra tarefa');
    return false;
  }

  // ---------------------------------------------------------------- limites impostos pelo código (tier e chamadas)

  /**
   * Barreira de limites, checada ANTES de cada chamada real: teto de tier da pista (a rota atual não pode estar acima)
   * e teto de chamadas reais da ferramenta. Devolve o desfecho `needs_user` (tier_ceiling / call_cap) ou undefined.
   */
  async barreiraDeLimites(t: Tarefa, papel: PapelPipeline): Promise<Desfecho | undefined> {
    const rota = t.route!;
    const teto = tetoDeTier(this.cfg.routing.maxTierByLane, t.limitesRun, rota.lane);
    if (teto !== undefined && rota.tier > teto) {
      return this.desfechoDeTier(rota.tier, rota.lane, teto, `chamada do ${papel}`);
    }
    const cap = tetoDeChamadas(this.cfg.limits.maxRealCallsPerRun, t.limitesRun, rota.provider);
    const feitas = t.chamadasReais?.[rota.provider] ?? 0;
    if (cap !== undefined && feitas >= cap) {
      await this.evento('call_cap_reached', { ferramenta: rota.provider, feitas, teto: cap, role: papel });
      return {
        status: 'needs_user',
        motivo: 'call_cap',
        detalhe:
          `teto de chamadas reais da ferramenta ${rota.provider} atingido (${feitas} de ${cap}); a chamada do ${papel} NÃO foi feita. ` +
          `Para continuar, revise o estado e rode: orchestra resume ${this.taskId} (o teto vale para o run inteiro; aumente limits.maxRealCallsPerRun ou abra um novo run).`,
      };
    }
    return undefined;
  }

  async desfechoDeTier(tier: number, lane: ProviderId, teto: number, contexto: string): Promise<Desfecho> {
    await this.evento('tier_ceiling', { tier, lane, teto, contexto });
    return {
      status: 'needs_user',
      motivo: 'tier_ceiling',
      detalhe:
        `o tier ${tier} (${contexto}) passa do teto de tier ${teto} da pista ${lane}; a chamada acima do limite NÃO foi feita. ` +
        `Revise o resultado na worktree; para permitir o tier maior ajuste routing.maxTierByLane ou --max-tier e rode: orchestra resume ${this.taskId}.`,
    };
  }

  /** Conta uma chamada real da ferramenta (persistido ANTES da chamada: uma chamada interrompida também consumiu cota). */
  async contarChamada(ferramenta: ProviderId): Promise<number> {
    const atual = await this.ler();
    const base = atual.chamadasReais ?? { claude: 0, antigravity: 0 };
    const novo = { ...base, [ferramenta]: base[ferramenta] + 1 };
    await this.persistir({ chamadasReais: novo });
    return novo[ferramenta];
  }

  /**
   * Quebra-loop (limits.maxRepeatedFailure): registra a falha do papel e para o run (`needs_user: repeated_failure`)
   * quando o MESMO motivo (ver core/limites.ts) se repete em falhas consecutivas do mesmo papel.
   */
  async verificarFalhaRepetida(papel: 'tester' | 'reviewer', relatorio: string, iter: number): Promise<Desfecho | undefined> {
    const assinatura = papel === 'tester' ? assinaturaDoTester(relatorio) : assinaturaDoReviewer(relatorio);
    const atual = await this.ler();
    const anterior = atual.falhasConsecutivas?.[papel];
    const n = anterior && mesmoMotivo(anterior.assinatura, assinatura) ? anterior.n + 1 : 1;
    await this.persistir({ falhasConsecutivas: { ...(atual.falhasConsecutivas ?? {}), [papel]: { assinatura, n, iter } } });
    const limite = this.cfg.limits.maxRepeatedFailure;
    if (limite > 0 && n >= limite) {
      const motivo = descreverAssinatura(assinatura);
      await this.evento('repeated_failure', { role: papel, iter, vezes: n, limite, motivo });
      return {
        status: 'needs_user',
        motivo: 'repeated_failure',
        detalhe:
          `o ${papel} falhou ${n} vezes seguidas pelo mesmo motivo (limite ${limite}): ${motivo || '(sem itens extraíveis)'}. ` +
          `Outra iteração repetiria a falha; revise o critério/ambiente e rode: orchestra resume ${this.taskId}.`,
      };
    }
    return undefined;
  }

  /** Papel passou (APPROVED/PASSED): zera a contagem de falhas repetidas dele. */
  async zerarFalhaRepetida(papel: 'tester' | 'reviewer'): Promise<void> {
    const atual = await this.ler();
    if (!atual.falhasConsecutivas?.[papel]) return;
    const resto = { ...atual.falhasConsecutivas };
    delete resto[papel];
    await this.persistir({ falhasConsecutivas: resto });
  }

  /**
   * Uma chamada de papel, com tudo em volta: patch de segurança (papéis somente leitura), snapshots,
   * retentativas de erro transitório, scope guard e contabilidade de uso. Não interpreta a resposta.
   */
  async chamar(args: {
    t: Tarefa;
    papel: PapelPipeline;
    iter: number;
    prompt: string;
    rawName: string;
  }): Promise<ResultadoChamada> {
    const { papel, iter } = args;
    let t = args.t;
    const rota = t.route!;
    const provider = this.deps.providers[rota.provider];
    let monitorados = planejarMonitoramento(this.cfg, rota.lane, t.authorizations ?? [], {});
    const comandos = comandosParaTarefa(this.cfg, rota.lane, t.repos, papel, t.validacao);
    let dirs = monitorados.map((m) => m.dir);
    const timeoutMs = this.cfg.timeouts[`${papel}Ms` as const];
    const arquivos = new Set<string>();
    let tentativa = 0;
    const retentativas = { overloaded: 0, timeout: 0, badOutput: 0 };

    for (;;) {
      if (this.interrompido) return { tipo: 'interrompido' };

      // Limites impostos pelo código (teto de tier da pista e de chamadas reais da ferramenta), ANTES de qualquer chamada.
      const barreira = await this.barreiraDeLimites(await this.ler(), papel);
      if (barreira) return { tipo: 'fim', desfecho: barreira };

      // Nunca tentar durante o cooldown da pista (vale também para retentativas): a tarefa fica estacionada.
      const estadoPista = (await lerPistas(this.cfg)).lanes[rota.lane];
      const cd = cooldownAtivo(estadoPista, this.agoraMs());
      if (cd) {
        const porque = estadoPista.cooldownMotivo ? ` (${estadoPista.cooldownMotivo})` : '';
        return {
          tipo: 'fim',
          desfecho: { status: 'waiting_lane', motivo: `pista ${rota.lane} em cooldown até ${cd.toISOString()}${porque}` },
        };
      }
      // Teto global de tentativas por chamada (1 + retentativas de qualquer tipo): sem laço infinito.
      if (tentativa >= this.cfg.retries.maxAttemptsPerCall) {
        return {
          tipo: 'fim',
          desfecho: { status: 'blocked', motivo: 'max_attempts', detalhe: `${tentativa} tentativas na chamada do ${papel} (teto retries.maxAttemptsPerCall)` },
        };
      }

      // Guarda cruzada (opcional): a outra pista só é monitorada enquanto estiver ociosa; avaliada a cada tentativa.
      const guardaCruzada = await this.guardaCruzadaAtiva(rota.lane);
      monitorados = planejarMonitoramento(this.cfg, rota.lane, t.authorizations ?? [], { outraPista: guardaCruzada });
      dirs = monitorados.map((m) => m.dir);

      // Patch de segurança ANTES de cada chamada de papel somente leitura (o modo plan do agy não impede escrita).
      if (SOMENTE_LEITURA.has(papel)) {
        t = await this.ler();
        const prefixoPatch = `iter-${NN(iter)}-${papel}-`;
        const seq = (t.safetyPatches ?? []).filter((d) => basename(d).startsWith(prefixoPatch)).length + 1;
        const salvo = await salvarPatchDeSeguranca({
          stateDir: this.cfg.stateDir,
          taskId: this.taskId,
          nome: `iter-${NN(iter)}-${papel}-${NN(seq)}`,
          pastas: monitorados.filter((m) => m.tipo === 'propria_pista').map((m) => ({ repo: m.repo, dir: m.dir })),
        });
        t = await this.persistir(
          { safetyPatches: [...(t.safetyPatches ?? []), salvo.dir] },
          { event: 'safety_patch_saved', role: papel, iter, dir: salvo.dir, falhou: salvo.falhou },
        );
        if (salvo.falhou) {
          const erros = salvo.manifesto.repos.filter((r) => r.erro).map((r) => `${r.repo}: ${r.erro}`);
          return {
            tipo: 'fim',
            desfecho: { status: 'needs_user', motivo: 'safety_patch_failed', detalhe: `não foi possível salvar o patch de segurança (${erros.join('; ')}); a chamada não foi feita` },
          };
        }
      }

      if (!SOMENTE_LEITURA.has(papel) && !t.trabalhoIniciado) t = await this.persistir({ trabalhoIniciado: true });
      const antes = await tirarSnapshots(dirs);
      const chamadaN = await this.contarChamada(rota.provider);
      const tetoChamadas = tetoDeChamadas(this.cfg.limits.maxRealCallsPerRun, t.limitesRun, rota.provider);
      await this.evento('role_started', {
        role: papel,
        iter,
        tier: rota.tier,
        provider: rota.provider,
        model: rota.model,
        effort: rota.effort,
        tentativa,
        chamada: chamadaN,
        teto: tetoChamadas ?? null,
      });
      const nomeRaw = tentativa === 0 ? args.rawName : `${args.rawName}-t${tentativa}`;
      const resultado: RunResult = await provider.run({
        model: rota.model,
        effort: rota.effort,
        role: papel,
        prompt: args.prompt,
        cwd: this.cfg.agentCwd,
        mode: MODO_DO_PAPEL[papel],
        timeoutMs,
        negarCaminhos: this.negarCaminhos(t),
        ferramentasNegadas: ferramentasNegadasDoPapel(papel),
        ...(comandos ? { permitirComandos: comandos.regras, negarComandos: comandos.negar } : {}),
        rawDir: join(this.dirIter(iter), 'raw'),
        rawName: nomeRaw,
        ...(this.deps.signal ? { signal: this.deps.signal } : {}),
      });
      tentativa++;

      // Uso: contado mesmo em falha (a chamada consumiu cota).
      const atual = await this.ler();
      // Negações de permissão da CLI (Claude): guardadas na tarefa (status e summary) e em events.jsonl.
      const negacoes = resultado.permissionDenials ?? [];
      this.negacoesPorIteracao.set(iter, (this.negacoesPorIteracao.get(iter) ?? 0) + negacoes.length);
      t = await this.persistir({
        usage: { calls: (atual.usage?.calls ?? 0) + 1, costUsd: (atual.usage?.costUsd ?? 0) + (resultado.usage?.costUsd ?? 0) },
        ...(negacoes.length > 0
          ? { negacoes: [...(atual.negacoes ?? []), ...negacoes.map((n) => ({ iter, role: papel, tool: n.tool, alvo: n.alvo }))].slice(0, MAX_NEGACOES_NA_TAREFA) }
          : {}),
      });
      await this.evento('role_finished', {
        role: papel,
        iter,
        ok: resultado.ok,
        durationMs: resultado.durationMs,
        ...(resultado.error ? { erro: resultado.error.kind, mensagem: resultado.error.message } : {}),
      });
      if (negacoes.length > 0) await this.evento('permission_denied', { role: papel, iter, tentativa: tentativa - 1, n: negacoes.length, itens: negacoes });

      // Scope guard: sempre, inclusive depois de falha (o agente pode ter escrito antes de cair).
      const depois = await tirarSnapshots(dirs);
      // Se a outra pista foi ocupada durante a chamada (outra tarefa), a diferença pode ser legítima: descarta a comparação.
      let avaliados = monitorados;
      if (guardaCruzada && !(await this.outraPistaOciosa(rota.lane))) {
        avaliados = monitorados.filter((m) => m.tipo !== 'outra_pista');
        await this.avisarGuardaCruzada('desligada', 'a outra pista foi ocupada durante a chamada; comparação descartada');
      }
      const violacoes = avaliarEstagio({ papel, monitorados: avaliados, antes, depois, testPathGlobs: this.cfg.testPathGlobs });
      if (avaliados.some((m) => m.tipo === 'outra_pista')) {
        const diferencas = violacoes.filter((v) => v.tipo === 'outra_pista_alterada').length;
        await this.evento('cross_lane_guard_checked', { role: papel, iter, tentativa: tentativa - 1, pastas: avaliados.filter((m) => m.tipo === 'outra_pista').length, diferencas });
      }
      for (const m of monitorados) {
        const a = antes.get(m.dir);
        const d = depois.get(m.dir);
        if (a && d) for (const f of diffSnapshot(a, d).arquivos) arquivos.add(`${m.repo}:${f}`);
      }
      if (violacoes.length > 0) return { tipo: 'violacao', violacoes, resultado };

      // Disjuntor de permissão: negações somadas na iteração acima do limite param a tarefa ANTES do próximo papel.
      // A contagem é desta execução do pipeline (um `resume` recomeça do zero, senão travaria de novo na hora).
      const somadas = this.negacoesPorIteracao.get(iter) ?? 0;
      const limite = this.cfg.limits.maxPermissionDenialsPerIteration;
      if (somadas > limite) {
        const itens = ((await this.ler()).negacoes ?? []).filter((n) => n.iter === iter).slice(-5).map((n) => `${n.role}: ${n.tool} → ${n.alvo.split('\n')[0]!.slice(0, 80)}`);
        await this.evento('permission_circuit_breaker', { role: papel, iter, somadas, limite });
        return {
          tipo: 'fim',
          desfecho: {
            status: 'needs_user',
            motivo: 'permission_denials',
            detalhe:
              `${somadas} negação(ões) de permissão na iteração ${iter} (limite ${limite}); parei antes do próximo papel. ` +
              `Últimas: ${itens.join(' | ')}. Revise a allow-list e a seção "Comandos permitidos" do handoff; depois: orchestra resume ${this.taskId}`,
          },
        };
      }

      if (this.interrompido) return { tipo: 'interrompido' };

      if (resultado.ok) {
        return { tipo: 'ok', resultado, arquivos: [...arquivos], producao: this.arquivosDeProducao(arquivos) };
      }

      // Erros transitórios: retentativa com limite (retries da config). Demais: quem chamou decide.
      const kind = resultado.error?.kind;
      if (kind === 'overloaded' && retentativas.overloaded < this.cfg.retries.overloaded) {
        retentativas.overloaded++;
        await this.evento('retry', { role: papel, iter, motivo: 'overloaded', n: retentativas.overloaded });
        const espera = this.deps.backoffMs
          ? this.deps.backoffMs(retentativas.overloaded)
          : calcularBackoffMs(
              retentativas.overloaded,
              this.cfg.retries.backoffBaseMs,
              this.cfg.retries.backoffMaxMs,
              this.deps.aleatorio ? this.deps.aleatorio() : Math.random(),
            );
        await this.evento('backoff', { role: papel, iter, n: retentativas.overloaded, esperaMs: espera });
        await this.esperar(espera);
        continue;
      }
      if (kind === 'timeout' && retentativas.timeout < this.cfg.retries.timeout) {
        retentativas.timeout++;
        await this.evento('retry', { role: papel, iter, motivo: 'timeout', n: retentativas.timeout });
        continue;
      }
      if (kind === 'bad-output' && retentativas.badOutput < this.cfg.retries.badOutput) {
        retentativas.badOutput++;
        await this.evento('retry', { role: papel, iter, motivo: 'bad-output', n: retentativas.badOutput });
        continue;
      }
      return { tipo: 'erro', resultado };
    }
  }

  /** Arquivos alterados (`repo:caminho`) que não são de teste: mudança de código de produção. */
  private arquivosDeProducao(arquivos: Set<string>): string[] {
    return [...arquivos].filter((a) => !ehArquivoDeTeste(a.slice(a.indexOf(':') + 1), this.cfg.testPathGlobs));
  }

  /**
   * Chama o papel e valida o formato da resposta; formato inválido gera reprompt (retries.badOutput vezes).
   * `montar` recebe a correção (texto do que estava errado) e devolve o handoff.
   */
  async chamarComFormato<V>(args: {
    t: Tarefa;
    papel: PapelPipeline;
    iter: number;
    montar: (correcao?: string) => string;
    validar: (texto: string) => { ok: true; valor: V } | { ok: false; motivo: string; correcao?: string; codigoFinal?: string };
    /** Motivo do needs_user quando o reprompt não resolve (padrão: bad_output). */
    motivoFinal?: string;
  }): Promise<PassoFormato<V>> {
    let correcao: string | undefined;
    let codigoFinal: string | undefined;
    let t = args.t;
    const arquivos = new Set<string>();
    for (let n = 0; n <= this.cfg.retries.badOutput; n++) {
      let prompt: string;
      try {
        prompt = args.montar(correcao);
      } catch (e) {
        if (e instanceof HandoffGrandeDemais) {
          return { tipo: 'fim', desfecho: { status: 'blocked', motivo: 'handoff_too_large', detalhe: e.message } };
        }
        throw e;
      }
      await gravarHandoff(this.cfg.stateDir, this.taskId, args.iter, args.papel, prompt, n === 0 ? '' : `-reprompt-${n}`);
      const c = await this.chamar({
        t,
        papel: args.papel,
        iter: args.iter,
        prompt,
        rawName: n === 0 ? args.papel : `${args.papel}-reprompt-${n}`,
      });
      t = await this.ler();
      if (c.tipo === 'ok') {
        for (const a of c.arquivos) arquivos.add(a);
        const v = args.validar(c.resultado.text);
        if (v.ok) return { tipo: 'ok', valor: v.valor, texto: c.resultado.text, arquivos: [...arquivos], producao: [...arquivos].filter((a) => !ehArquivoDeTeste(a.slice(a.indexOf(':') + 1), this.cfg.testPathGlobs)) };
        correcao = v.correcao ?? `${v.motivo}. Emita apenas o relatório no formato exigido, com a linha de status exata.`;
        codigoFinal = v.codigoFinal;
        await this.evento('reprompt', { role: args.papel, iter: args.iter, motivo: v.motivo });
        continue;
      }
      return await this.tratarFalhaDeChamada(c, args.papel);
    }
    return {
      tipo: 'fim',
      desfecho: { status: 'needs_user', motivo: codigoFinal ?? args.motivoFinal ?? 'bad_output', detalhe: `a resposta do ${args.papel} continuou fora do formato após ${this.cfg.retries.badOutput} reprompt(s): ${correcao ?? ''}` },
    };
  }

  /** Traduz uma chamada que não deu certo em desfecho (ou aplica o fallback de cota e repete a etapa). */
  async tratarFalhaDeChamada(c: Exclude<ResultadoChamada, { tipo: 'ok' }>, papel: PapelPipeline): Promise<PassoFormato<never>> {
    if (c.tipo === 'interrompido') return { tipo: 'fim', desfecho: { status: 'needs_user', motivo: 'interrupted' } };
    if (c.tipo === 'fim') return { tipo: 'fim', desfecho: c.desfecho };
    if (c.tipo === 'violacao') {
      const t = await this.ler();
      const patch = t.safetyPatches?.[t.safetyPatches.length - 1];
      const lista = c.violacoes.map((v) => `[${v.tipo}] ${v.detalhe}`).join('; ');
      const restaura = patch
        ? ` Patch de segurança (estado anterior à chamada): ${patch} — passos manuais de restauração em ${join(patch, 'RESTAURAR.md')}. O orquestrador não desfaz nada.`
        : ' (papel com escrita: não há patch de segurança desta chamada; revise o diff da worktree.)';
      await this.evento('scope_violation', { role: papel, violacoes: c.violacoes, patch: patch ?? null });
      return { tipo: 'fim', desfecho: { status: 'needs_user', motivo: 'scope_violation', detalhe: lista + restaura } };
    }
    const erro = c.resultado.error;
    const kind = erro?.kind ?? 'unknown';
    const msg = erro?.message ?? 'erro desconhecido';
    switch (kind) {
      case 'quota': {
        const t = await this.ler();
        const lane = t.route!.lane;
        const ate = await this.entrarEmCooldown(lane, 'quota', erro?.detalhe ?? msg);
        const r = await this.aplicarFallback(msg, ate);
        if (r) return r;
        return {
          tipo: 'fim',
          desfecho: {
            status: 'blocked',
            motivo: 'quota',
            detalhe: `${msg}. A pista ${lane} ficou em cooldown até ${ate.toISOString()} (${formatarDuracao(ate.getTime() - this.agoraMs())}); ` +
              `este tier não tem fallback automático. Depois disso: orchestra resume ${this.taskId}.`,
          },
        };
      }
      case 'rate-limit': {
        // Limite temporário: a pista entra em cooldown e a tarefa espera (estacionada) até ele expirar.
        const t = await this.ler();
        const lane = t.route!.lane;
        const ate = await this.entrarEmCooldown(lane, 'rate-limit', erro?.detalhe ?? msg);
        return {
          tipo: 'fim',
          desfecho: {
            status: 'waiting_lane',
            motivo: `rate-limit: pista ${lane} em cooldown até ${ate.toISOString()}`,
            detalhe: `${msg}. A tarefa retoma sozinha (scheduler) ou com "orchestra resume ${this.taskId}" depois do cooldown.`,
          },
        };
      }
      case 'overloaded':
        return { tipo: 'fim', desfecho: { status: 'blocked', motivo: 'overloaded', detalhe: msg } };
      case 'timeout':
        return { tipo: 'fim', desfecho: { status: 'blocked', motivo: 'timeout', detalhe: msg } };
      case 'auth': {
        // Sem retry automático: instruções em português (mensagem configurável em `messages.auth`).
        const t = await this.ler();
        const modelo = this.cfg.messages.auth[t.route!.provider];
        return { tipo: 'fim', desfecho: { status: 'needs_user', motivo: 'auth', detalhe: preencherMensagem(modelo, { id: this.taskId, erro: msg }) } };
      }
      case 'cli-missing': {
        const t = await this.ler();
        const prov = t.route!.provider;
        const bin = prov === 'claude' ? this.cfg.bins.claude : this.cfg.bins.agy;
        const modelo = this.cfg.messages.cliMissing[prov];
        return { tipo: 'fim', desfecho: { status: 'needs_user', motivo: 'cli_missing', detalhe: preencherMensagem(modelo, { id: this.taskId, bin, erro: msg }) } };
      }
      case 'bad-output':
        return { tipo: 'fim', desfecho: { status: 'needs_user', motivo: 'bad_output', detalhe: msg } };
      case 'bad-input':
        return { tipo: 'fim', desfecho: { status: 'failed', motivo: 'bad_input', detalhe: msg } };
      default:
        return { tipo: 'fim', desfecho: { status: 'failed', motivo: 'unknown_error', detalhe: msg } };
    }
  }

  // ---------------------------------------------------------------- pista, locks, escalada, fallback

  /**
   * Fallback de cota do tier 4 (01 §8): Antigravity → Claude Sonnet, na pista do Claude. O plano é
   * reaproveitado; o trabalho parcial na worktree do Antigravity NÃO é carregado (fica intocado para o usuário).
   * Devolve `retry` (repetir a etapa com a nova rota) ou um desfecho (pista do Claude indisponível), ou undefined
   * se não há fallback aplicável.
   */
  async aplicarFallback(motivo: string, cooldownOrigem?: Date): Promise<PassoFormato<never> | undefined> {
    const t = await this.ler();
    const atual = t.route!;
    if (atual.fallbackUsed) return undefined;
    const primaria = resolverRota(this.cfg, atual.tier);
    const rf = rotaDeFallback(primaria);
    if (!rf || !primaria.fallback?.on.includes('quota')) return undefined;

    // As duas pistas em cooldown: nada a fazer agora. Mensagem clara com a previsão (a primeira que voltar).
    const estadoFallback = (await lerPistas(this.cfg)).lanes[rf.lane];
    const cdFallback = cooldownAtivo(estadoFallback, this.agoraMs());
    if (cdFallback) {
      const previsao = cooldownOrigem && cooldownOrigem.getTime() < cdFallback.getTime() ? cooldownOrigem : cdFallback;
      return {
        tipo: 'fim',
        desfecho: {
          status: 'blocked',
          motivo: 'quota',
          detalhe:
            `Cota da pista ${atual.lane} esgotada (${motivo}) e a pista ${rf.lane} também está em cooldown` +
            `${estadoFallback.cooldownMotivo ? ` (${estadoFallback.cooldownMotivo})` : ''}. ` +
            `Cooldowns: ${atual.lane} até ${cooldownOrigem?.toISOString() ?? '?'}, ${rf.lane} até ${cdFallback.toISOString()}. ` +
            `Previsão para tentar de novo: ${previsao.toISOString()} (em ${formatarDuracao(previsao.getTime() - this.agoraMs())}); depois: orchestra resume ${this.taskId}.`,
        },
      };
    }

    // Teto de tier da pista de destino: o fallback não pode levar a tarefa acima do limite da outra pista.
    const tetoFallback = tetoDeTier(this.cfg.routing.maxTierByLane, t.limitesRun, rf.lane);
    if (tetoFallback !== undefined && rf.tier > tetoFallback) {
      return { tipo: 'fim', desfecho: await this.desfechoDeTier(rf.tier, rf.lane, tetoFallback, `fallback de cota (${motivo})`) };
    }

    const pista = await this.adquirirPista(rf.lane, `fallback de cota aguarda a pista ${rf.lane}`, false);
    if (pista) return { tipo: 'fim', desfecho: pista };
    if (rf.lane !== atual.lane) await liberarPista(this.cfg, atual.lane);

    const temPlano = (await this.lerPlano()) !== undefined;
    await this.persistir(
      {
        route: rotaParaTarefa(rf, true),
        lane: rf.lane,
        // O trabalho parcial do Antigravity não existe na worktree do Claude: reinicia no Developer, sem relatórios antigos.
        stage: temPlano ? 'developer' : 'planner',
        reviewValid: false,
        baseRelatorios: t.iteration ?? 1,
      },
      {
        event: 'fallback_applied',
        de: { provider: atual.provider, model: atual.model, lane: atual.lane },
        para: { provider: rf.provider, model: rf.model, lane: rf.lane },
        motivo,
        planoReaproveitado: temPlano,
      },
    );
    return { tipo: 'repetir' };
  }

  /**
   * Ocupa uma pista para a tarefa. Já ocupada por ela mesma = ok. Ocupada por outra / suja / cooldown:
   * `waiting_lane` com o motivo; em `--wait` o processo espera, senão a tarefa fica estacionada.
   * Devolve undefined quando a pista é da tarefa, ou o desfecho de espera.
   */
  async adquirirPista(lane: ProviderId, contexto?: string, permitirSuja?: boolean): Promise<Desfecho | undefined> {
    for (;;) {
      const t = await this.ler();
      const estado = (await lerPistas(this.cfg)).lanes[lane];
      const propria = estado.status === 'busy' && estado.taskId === this.taskId;

      // Tarefa que já segura uma pista em cooldown por COTA e tem fallback (tier 4): em vez de esperar o cooldown
      // inteiro, tenta o fallback para a pista do Claude (plano reaproveitado). Se o Claude também não puder, espera/bloqueia.
      const cdPropria = propria ? cooldownAtivo(estado, this.agoraMs()) : undefined;
      if (cdPropria && t.route && !t.route.fallbackUsed && lane === t.route.lane) {
        const fb = await this.aplicarFallback('pista em cooldown por cota', cdPropria);
        if (fb?.tipo === 'repetir') return undefined; // rota e pista já são as do fallback
        if (fb?.tipo === 'fim') return fb.desfecho;
      }

      const r = await ocuparPista(this.cfg, lane, this.taskId, {
        permitirWorktreeSuja: permitirSuja ?? t.trabalhoIniciado === true,
        agora: this.agoraMs(),
      });
      if (r.ok) {
        if (!propria) await this.persistir({ lane }, { event: 'lane_acquired', lane });
        return undefined;
      }
      const motivo = contexto ? `${contexto}: ${r.motivo}` : r.motivo;
      await this.persistir({ status: 'waiting_lane', motivo, lane: null, pid: t.wait ? process.pid : null }, { event: 'waiting_lane', lane, motivo });
      if (!t.wait) return { status: 'waiting_lane', motivo };
      if (this.interrompido) return { status: 'needs_user', motivo: 'interrupted' };
      await this.esperar(this.deps.intervaloEsperaMs ?? 5000);
      if (this.interrompido) return { status: 'needs_user', motivo: 'interrupted' };
    }
  }

  /** Locks de recurso decididos pelo PLANO (`migrations:<repo>`). Idempotente para o dono. */
  async garantirLocks(): Promise<Desfecho | undefined> {
    for (;;) {
      const t = await this.ler();
      const nomes = t.locksNecessarios ?? [];
      const obtidos: string[] = [];
      let conflito: { nome: string; dono: { pid: number; taskId: string | null } } | undefined;
      for (const nome of nomes) {
        const r = await adquirirLock(this.cfg.stateDir, nome, { taskId: this.taskId, ttlMs: TTL_LOCK_RECURSO_MS });
        if (r.ok) {
          obtidos.push(nome);
        } else if (r.dono.pid === process.pid && r.dono.taskId === this.taskId) {
          // já é nosso
        } else {
          conflito = { nome, dono: r.dono };
          break;
        }
      }
      if (!conflito) return undefined;
      // Sem segurar parte dos locks enquanto espera os outros (evita impasse entre tarefas).
      for (const nome of obtidos) await liberarLock(this.cfg.stateDir, nome, process.pid, this.taskId);
      const motivo = `lock ${conflito.nome} em uso pela tarefa ${conflito.dono.taskId ?? '?'} (pid ${conflito.dono.pid})`;
      await this.persistir({ status: 'waiting_lock', motivo, pid: t.wait ? process.pid : null }, { event: 'waiting_lock', lock: conflito.nome, motivo });
      if (!t.wait) return { status: 'waiting_lock', motivo };
      if (this.interrompido) return { status: 'needs_user', motivo: 'interrupted' };
      await this.esperar(this.deps.intervaloEsperaMs ?? 5000);
      if (this.interrompido) return { status: 'needs_user', motivo: 'interrupted' };
    }
  }

  async liberarLocks(): Promise<void> {
    const t = await this.ler();
    for (const nome of t.locksNecessarios ?? []) await liberarLock(this.cfg.stateDir, nome, process.pid, this.taskId);
  }

  /** Nomes de lock de migration para os repos de schema envolvidos na tarefa. */
  locksDeMigration(t: Tarefa): string[] {
    const repos = t.repos && t.repos.length > 0 ? t.repos : Object.keys(this.cfg.repos);
    return repos.filter((r) => this.cfg.schemaRepos.includes(r)).map((r) => `migrations:${r}`);
  }

  /** Avança para a próxima iteração (Developer), escalando esforço e depois tier na mesma ferramenta (D13). */
  async proximaIteracao(t: Tarefa, motivo: string): Promise<Desfecho | undefined> {
    const n = t.iteration ?? 1;
    if (n >= this.cfg.pipeline.maxIterations) {
      return { status: 'blocked', motivo: 'max_iterations', detalhe: `${n} iterações sem aprovação (${motivo})` };
    }
    let route = t.route!;
    let escalou: { de: RotaTarefa; para: RotaTarefa } | undefined;
    if (n >= this.cfg.routing.escalateAfterIteration) {
      let prox = proximoDegrau(this.cfg, paraRota(route));
      // Depois de um fallback (Claude Sonnet no degrau 4), o degrau 5 é o mesmo modelo: pula os idênticos.
      while (prox && prox.provider === route.provider && prox.model === route.model && prox.effort === (route.effort as Rota['effort'])) {
        prox = proximoDegrau(this.cfg, prox);
      }
      if (prox) {
        const nova = rotaParaTarefa(prox, route.fallbackUsed);
        escalou = { de: route, para: nova };
        route = nova;
      } else {
        await this.evento('escalation_unavailable', { iter: n + 1, route: { provider: route.provider, model: route.model, effort: route.effort } });
      }
    }
    await this.persistir(
      { iteration: n + 1, stage: 'developer', route },
      { event: 'iteration_advanced', de: n, para: n + 1, motivo },
    );
    if (escalou) await this.evento('escalated', { iter: n + 1, de: escalou.de, para: escalou.para });
    // Teto de tier: a escalada passaria do limite da pista. Para AQUI, antes de qualquer chamada na rota acima do teto
    // (a rota escalada fica gravada: um `resume` com o mesmo teto para de novo, na barreira da chamada).
    if (escalou) {
      const teto = tetoDeTier(this.cfg.routing.maxTierByLane, t.limitesRun, route.lane);
      if (teto !== undefined && route.tier > teto) return this.desfechoDeTier(route.tier, route.lane, teto, `escalada da iteração ${n + 1}`);
    }
    return undefined;
  }

  // ---------------------------------------------------------------- etapas

  private handoffBase(t: Tarefa, papel: PapelPipeline, iter: number) {
    const comandos = comandosParaTarefa(this.cfg, t.route!.lane, t.repos, papel, t.validacao);
    const recomendados = comandosRecomendadosParaTarefa(this.cfg, t.route!.lane, t.repos, papel);
    return {
      papel,
      iter,
      taskId: t.id,
      descricao: t.description,
      lane: t.route!.lane,
      cfg: this.cfg,
      autorizacoes: t.authorizations ?? [],
      ...(t.repos && t.repos.length > 0 ? { repos: t.repos } : {}),
      ...(comandos ? { comandos: comandos.formas } : {}),
      ...(recomendados ? { comandosRecomendados: recomendados } : {}),
      ...(t.validacao ? { validacao: t.validacao } : {}),
      ...(papel === 'planner' ? { comandosDoTester: comandosDoTesterParaTarefa(this.cfg, t.route!.lane, t.repos, t.validacao) ?? [] } : {}),
    };
  }

  async etapaPlanner(t: Tarefa): Promise<Desfecho | undefined> {
    const iter = t.iteration ?? 1;
    let plano = await this.lerPlano();
    if (plano === undefined) {
      const p = await this.chamarComFormato({
        t,
        papel: 'planner',
        iter,
        montar: (correcao) => montarHandoff({ ...this.handoffBase(t, 'planner', iter), recentes: {}, ...(correcao ? { correcao } : {}) }).texto,
        validar: (texto) => {
          const r = extrairPlano(cortarPlano(texto), this.cfg.planSections);
          if (!r.ok) return { ok: false, motivo: `PLANO incompleto: faltando ${r.faltando.join(', ')}` };
          // Critérios não verificáveis com os comandos do Tester (BOM/bytes/encoding...): reprompt ao Planner.
          const ruins = criteriosNaoVerificaveis(r.secoes.criteriosAceite ?? '', this.cfg.pipeline.unverifiableCriteriaPatterns);
          if (ruins.length > 0) {
            const comandosTester = comandosDoTesterParaTarefa(this.cfg, t.route!.lane, t.repos, t.validacao) ?? [];
            return {
              ok: false,
              codigoFinal: 'unverifiable_criteria',
              motivo: `PLANO com ${ruins.length} critério(s) de aceite não verificável(is): ${ruins.map((l) => l.slice(0, 80)).join(' | ')}`,
              correcao:
                `A seção ${this.cfg.planSections.criteriosAceite} do PLANO exige verificações que o Tester não consegue fazer com os comandos que terá: ${ruins.map((l) => l.slice(0, 120)).join(' | ')}. ` +
                `Reescreva os critérios de aceite usando SOMENTE o que dá para verificar com estes comandos: ${comandosTester.join(' ; ') || '(os comandos do handoff)'}; ` +
                'tire bytes, BOM, encoding e fim de linha dos critérios (se for um risco, registre em "Riscos" ou "Fora de escopo"). Emita o PLANO completo, com as seções 1 a 10.',
            };
          }
          return { ok: true, valor: r };
        },
      });
      if (p.tipo === 'repetir') return undefined; // fallback aplicado: a etapa roda de novo com a nova rota
      if (p.tipo === 'fim') return p.desfecho;
      plano = cortarPlano(p.texto);
      await escreverAtomico(join(this.dirTarefa(), 'plan.md'), plano);
      await this.evento('plan_saved', { alterar: p.valor.caminhosAlterar.length, criar: p.valor.caminhosCriar.length });
    }

    // Locks de migration: decididos pelo PLANO, não pelo needsSchemaChange da classificação.
    const lido = extrairPlano(plano, this.cfg.planSections);
    const migracao = lido.ok && planoIndicaMigration(lido.secoes.impactoBd ?? '');
    const locks = migracao ? this.locksDeMigration(t) : [];
    if (migracao && locks.length === 0) {
      await this.evento('migration_sem_repo_de_schema', { aviso: 'o plano indica migration, mas nenhum repo da tarefa está em schemaRepos; nenhum lock adquirido' });
    }
    const originais = lido.ok ? [...new Set([...lido.caminhosAlterar, ...lido.caminhosCriar])] : [];
    const previstos = [...new Set(originais.map(normalizarCaminhoPrevisto))];
    await this.persistir(
      { stage: 'developer', iteration: 1, locksNecessarios: locks, reviewValid: false, arquivosPrevistos: previstos, arquivosPrevistosOriginais: originais },
      { event: 'plan_ready', migration: migracao, locks, arquivos: previstos.length },
    );
    // Advisory: avisa (status e summary.md), nunca bloqueia.
    await registrarSobreposicoes(this.cfg.stateDir, this.taskId);
    return undefined;
  }

  async etapaDeveloper(t: Tarefa): Promise<Desfecho | undefined> {
    const espera = await this.garantirLocks();
    if (espera) return espera;
    t = await this.ler();
    const iter = t.iteration ?? 1;
    const plano = (await this.lerPlano()) ?? '(plano ausente)';
    const rel = await this.coletarRelatorios(t, 'developer', iter);

    const p = await this.chamarComFormato<DevReport>({
      t,
      papel: 'developer',
      iter,
      montar: (correcao) =>
        montarHandoff({ ...this.handoffBase(t, 'developer', iter), plano, ...rel, ...(correcao ? { correcao } : {}) }).texto,
      validar: (texto) => {
        const r = parseDevReport(texto);
        return r ? { ok: true, valor: r } : { ok: false, motivo: `bloco "${ROTULOS.devReport} (ITER ${iter})" não encontrado` };
      },
    });
    if (p.tipo === 'repetir') return undefined;
    if (p.tipo === 'fim') return p.desfecho;

    await escreverAtomico(join(this.dirIter(iter), 'dev-report.md'), desdeRotulo(p.texto, ROTULOS.devReport));

    // Migration criada sem lock decidido pelo plano: tenta adquirir agora; conflito = decisão do usuário.
    if (p.valor.migracao && (t.locksNecessarios ?? []).length === 0) {
      const nomes = this.locksDeMigration(t);
      await this.evento('migration_sem_lock_no_plano', { migracao: p.valor.migracao, locks: nomes });
      if (nomes.length > 0) {
        await this.persistir({ locksNecessarios: nomes });
        const espera2 = await this.garantirLocks();
        if (espera2) return { status: 'needs_user', motivo: 'migration_lock_conflict', detalhe: `o Developer criou a migration ${p.valor.migracao} sem lock no plano e ${espera2.motivo}` };
      }
    }

    // Mudança de código de produção invalida a aprovação do Reviewer (reinício no Reviewer, 01 §4).
    const t2 = await this.ler();
    const reviewValid = (t2.reviewValid ?? false) && p.producao.length === 0;
    const proxima: EtapaPipeline = reviewValid ? 'tester' : 'reviewer';
    await this.persistir(
      { stage: proxima, reviewValid },
      { event: 'developer_done', iter, producao: p.producao, arquivos: p.arquivos, migracao: p.valor.migracao, proxima },
    );
    await this.verificarEol(await this.ler(), iter);
    return this.verificarPlanoDiff(await this.ler(), iter);
  }

  /**
   * Política de EOL (pendência 24): avisa (`eol_mismatch`, sem bloquear) quando as linhas adicionadas pelo Developer usam
   * EOL diferente das linhas intactas do arquivo. Somente leitura; falha de leitura não derruba a tarefa.
   */
  private async verificarEol(t: Tarefa, iter: number): Promise<void> {
    if (!this.cfg.pipeline.eolCheck) return;
    const lane = t.route!.lane;
    const envolvidos = Object.values(this.cfg.repos).filter((r) => !t.repos || t.repos.length === 0 || t.repos.includes(r.name));
    for (const r of envolvidos) {
      let achados;
      try {
        achados = await verificarEolDaWorktree(r.worktrees[lane]);
      } catch {
        continue;
      }
      for (const a of achados) await this.evento('eol_mismatch', { iter, repo: r.name, ...a });
    }
  }

  /**
   * Plano × diff (pendência 18): compara os arquivos alterados na worktree da pista com os do PLANO. `warn` registra o
   * evento e leva a lista ao Reviewer; `block` para a tarefa (a etapa seguinte já está gravada: `resume` segue para ela).
   */
  private async verificarPlanoDiff(t: Tarefa, iter: number): Promise<Desfecho | undefined> {
    const modo = t.planDiffCheck ?? this.cfg.pipeline.planDiffCheck; // `--plan-diff` do run vence a config
    if (modo === 'off') return undefined;
    let previstos = t.arquivosPrevistosOriginais;
    if (previstos === undefined) {
      const plano = await this.lerPlano();
      const lido = plano ? extrairPlano(plano, this.cfg.planSections) : undefined;
      previstos = lido?.ok ? [...new Set([...lido.caminhosAlterar, ...lido.caminhosCriar])] : [];
    }
    const lane = t.route!.lane;
    const alterados = await arquivosAlteradosDaPista(this.cfg, lane, t.repos);
    const r = compararPlanoDiff({ previstos, alterados, prefixos: prefixosDasWorktrees(this.cfg, lane, t.repos), testPathGlobs: this.cfg.testPathGlobs });
    if (r.semLista) {
      await this.persistir({ planDiff: null }, { event: 'plan_diff_skipped', iter, motivo: 'plano_sem_lista_de_arquivos' });
      return undefined;
    }
    if (r.ok) {
      await this.persistir({ planDiff: null });
      return undefined;
    }
    const pd = { iter, previstos, alterados, extras: r.extras, faltando: r.faltando };
    await this.persistir({ planDiff: pd }, { event: 'plan_diff_mismatch', modo, ...pd });
    if (modo === 'block') {
      return {
        status: 'needs_user',
        motivo: 'plan_diff_mismatch',
        detalhe: `arquivos alterados não batem com o plano. Fora do plano: ${r.extras.join(', ') || '(nenhum)'}; previstos e não alterados: ${r.faltando.join(', ') || '(nenhum)'}. Revise a worktree e rode: orchestra resume ${this.taskId} (segue para a etapa seguinte).`,
      };
    }
    return undefined;
  }

  async etapaReviewer(t: Tarefa): Promise<Desfecho | undefined> {
    const iter = t.iteration ?? 1;
    const plano = (await this.lerPlano()) ?? '(plano ausente)';
    const rel = await this.coletarRelatorios(t, 'reviewer', iter);
    const planDiff = (await this.ler()).planDiff;
    const p = await this.chamarComFormato<'APPROVED' | 'REJECTED'>({
      t,
      papel: 'reviewer',
      iter,
      montar: (correcao) =>
        montarHandoff({ ...this.handoffBase(t, 'reviewer', iter), plano, ...rel, ...(planDiff ? { planDiff } : {}), ...(correcao ? { correcao } : {}) }).texto,
      validar: (texto) => {
        const s = parseStatus(texto, 'REVIEW');
        if (!s.ok) return { ok: false, motivo: s.detalhe };
        const ruins = inconsistenciaAprovacao(s.valor, parseFindings(texto));
        if (ruins.length > 0) {
          return { ok: false, motivo: `${ROTULOS.reviewStatus}: APPROVED é inconsistente com findings ${ruins.map((f) => `${f.id}[${f.severidade}]`).join(', ')}` };
        }
        return { ok: true, valor: s.valor as 'APPROVED' | 'REJECTED' };
      },
    });
    if (p.tipo === 'repetir') return undefined;
    if (p.tipo === 'fim') return p.desfecho;

    await escreverAtomico(join(this.dirIter(iter), 'review-report.md'), desdeRotulo(p.texto, ROTULOS.reviewReport));
    const atual = await this.ler();
    const lastStatus = { review: p.valor as string, test: atual.lastStatus?.test ?? null };
    if (p.valor === 'APPROVED') {
      await this.persistir({ stage: 'tester', reviewValid: true, lastStatus }, { event: 'review_approved', iter });
      await this.zerarFalhaRepetida('reviewer');
      return undefined;
    }
    await this.persistir({ reviewValid: false, lastStatus }, { event: 'review_rejected', iter });
    const repetida = await this.verificarFalhaRepetida('reviewer', desdeRotulo(p.texto, ROTULOS.reviewReport), iter);
    if (repetida) return repetida;
    return this.proximaIteracao(await this.ler(), 'review rejeitado');
  }

  async etapaTester(t: Tarefa): Promise<Desfecho | undefined> {
    const iter = t.iteration ?? 1;
    const plano = (await this.lerPlano()) ?? '(plano ausente)';
    const rel = await this.coletarRelatorios(t, 'tester', iter);
    const p = await this.chamarComFormato<'PASSED' | 'FAILED'>({
      t,
      papel: 'tester',
      iter,
      montar: (correcao) =>
        montarHandoff({ ...this.handoffBase(t, 'tester', iter), plano, ...rel, ...(correcao ? { correcao } : {}) }).texto,
      validar: (texto) => {
        const s = parseStatus(texto, 'TEST');
        if (!s.ok) return { ok: false, motivo: s.detalhe };
        // strictAcceptanceCriteria: PASSED com critérios `[ ]` em aberto no TEST REPORT é inconsistência.
        if (this.cfg.pipeline.strictAcceptanceCriteria && s.valor === 'PASSED') {
          const abertos = criteriosEmAberto(desdeRotulo(texto, ROTULOS.testReport));
          if (abertos.length > 0) {
            return {
              ok: false,
              motivo: `TEST STATUS: PASSED com ${abertos.length} critério(s) de aceite em aberto ([ ])`,
              correcao:
                `Você emitiu TEST STATUS: PASSED, mas deixou ${abertos.length} critério(s) de aceite em aberto ([ ]): ${abertos.map((a) => a.slice(0, 100)).join(' | ')}. ` +
                'Verifique cada um com os comandos permitidos e marque [x], ou, se não for possível verificar, emita TEST STATUS: FAILED explicando o bloqueio. ' +
                'Emita apenas o TEST REPORT completo, com a linha de status exata.',
            };
          }
        }
        return { ok: true, valor: s.valor as 'PASSED' | 'FAILED' };
      },
      motivoFinal: 'acceptance_criteria_open',
    });
    if (p.tipo === 'repetir') return undefined;
    if (p.tipo === 'fim') return p.desfecho;

    await escreverAtomico(join(this.dirIter(iter), 'test-report.md'), desdeRotulo(p.texto, ROTULOS.testReport));
    const atual = await this.ler();
    const lastStatus = { review: atual.lastStatus?.review ?? null, test: p.valor as string };
    if (p.valor === 'PASSED') {
      await this.persistir({ lastStatus }, { event: 'test_passed', iter });
      await this.zerarFalhaRepetida('tester');
      return { status: 'done', motivo: null };
    }
    await this.persistir({ lastStatus }, { event: 'test_failed', iter });
    const repetida = await this.verificarFalhaRepetida('tester', desdeRotulo(p.texto, ROTULOS.testReport), iter);
    if (repetida) return repetida;
    return this.proximaIteracao(await this.ler(), 'teste falhou');
  }

  // ---------------------------------------------------------------- laço principal e encerramento

  async executar(): Promise<Tarefa> {
    try {
      for (;;) {
        if (this.interrompido) return await this.encerrar({ status: 'needs_user', motivo: 'interrupted' });
        const t = await this.ler();
        const stage = t.stage ?? 'planner';
        const iter = t.iteration ?? 1;
        if (iter > this.cfg.pipeline.maxIterations) {
          return await this.encerrar({ status: 'blocked', motivo: 'max_iterations' });
        }
        await this.persistir(
          { status: STATUS_DA_ETAPA[stage], motivo: null, stage, iteration: iter, pid: process.pid },
          { event: 'stage_started', stage, iter },
        );
        const atual = await this.ler();
        let desfecho: Desfecho | undefined;
        switch (stage) {
          case 'planner':
            desfecho = await this.etapaPlanner(atual);
            break;
          case 'developer':
            desfecho = await this.etapaDeveloper(atual);
            break;
          case 'reviewer':
            desfecho = await this.etapaReviewer(atual);
            break;
          case 'tester':
            desfecho = await this.etapaTester(atual);
            break;
        }
        if (desfecho) return await this.encerrar(desfecho);
      }
    } catch (e) {
      // Falha inesperada do próprio orquestrador: não deixa a tarefa "ativa" sem processo.
      const msg = (e as Error).message;
      await this.evento('internal_error', { mensagem: msg, pilha: (e as Error).stack?.split('\n').slice(0, 4).join(' | ') }).catch(() => undefined);
      return await this.encerrar({ status: 'failed', motivo: 'internal_error', detalhe: msg });
    }
  }

  /** Grava o estado final, o summary.md e libera locks (e a pista, se concluída). */
  async encerrar(d: Desfecho): Promise<Tarefa> {
    const estacionada = d.status === 'waiting_lane' || d.status === 'waiting_lock';
    await this.persistir(
      { status: d.status, motivo: d.motivo, pid: null, detalhe: d.detalhe ?? null },
      { event: 'task_finished', status: d.status, motivo: d.motivo, ...(d.detalhe ? { detalhe: d.detalhe } : {}) },
    );
    if (!estacionada) {
      await escreverResumo(this.cfg, this.taskId, d.detalhe).catch((e: Error) => this.evento('summary_failed', { mensagem: e.message }));
    }
    await this.liberarLocks();
    const t = await this.ler();
    // Pista: libera só em `done`. Em blocked/needs_user/failed ela continua da tarefa (resume ou `lane release`).
    if (d.status === 'done' && t.route) await liberarPista(this.cfg, t.route.lane);
    return t;
  }
}

export type ResultadoChamada =
  | { tipo: 'ok'; resultado: RunResult; arquivos: string[]; producao: string[] }
  | { tipo: 'erro'; resultado: RunResult }
  | { tipo: 'violacao'; violacoes: Violacao[]; resultado: RunResult }
  | { tipo: 'interrompido' }
  | { tipo: 'fim'; desfecho: Desfecho };

export type PassoFormato<V> =
  | { tipo: 'ok'; valor: V; texto: string; arquivos: string[]; producao: string[] }
  | { tipo: 'fim'; desfecho: Desfecho }
  | { tipo: 'repetir' };

/**
 * Executa (ou retoma) o pipeline de uma tarefa a partir do estágio salvo em task.json.
 * Pressupõe: tarefa com `route`, pista já ocupada por ela. Devolve a tarefa no estado final/estacionado.
 */
export async function executarPipeline(cfg: ResolvedConfig, taskId: string, deps: DepsPipeline): Promise<Tarefa> {
  return new Pipeline(cfg, taskId, deps).executar();
}

/** Expõe a espera de pista para o `run`/`resume` (mesmo comportamento do pipeline). */
export async function adquirirPistaDaTarefa(cfg: ResolvedConfig, taskId: string, lane: ProviderId, deps: DepsPipeline): Promise<Desfecho | undefined> {
  return new Pipeline(cfg, taskId, deps).adquirirPista(lane);
}

/** Registra o desfecho de uma espera (pista indisponível) como estado final/estacionado da tarefa. */
export async function encerrarTarefa(cfg: ResolvedConfig, taskId: string, deps: DepsPipeline, d: Desfecho): Promise<Tarefa> {
  return new Pipeline(cfg, taskId, deps).encerrar(d);
}

