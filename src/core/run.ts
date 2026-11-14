import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import { classificar, type ResultadoClassificacao } from './classifier.js';
import { comandosDoTesterParaTarefa, comandosParaTarefa, comandosRecomendadosParaTarefa } from './comandos.js';
import { gravarHandoff, montarHandoff, type PapelPipeline } from './handoff.js';
import { adquirirPistaDaTarefa, encerrarTarefa, executarPipeline, rotaParaTarefa, type DepsPipeline } from './pipeline.js';
import { recuperarInterrompidas } from './recovery.js';
import { parseLimitePorFerramenta, type LimitesRun, type PorFerramenta } from './limites.js';
import { resolverRota } from './router.js';
import { MODOS_VALIDACAO, type ModoValidacao } from './validacao.js';
import {
  atualizarTarefa,
  criarTarefa,
  escreverAtomico,
  lerTarefa,
  pastaTarefa,
  registrarEvento,
  type Tarefa,
} from './state.js';
import { processoVivo } from './locks.js';
import type { Provider } from '../providers/provider.js';

/** Erro de uso (opção inválida, tarefa inexistente): vira exit 1 na CLI. */
export class UsoInvalido extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'UsoInvalido';
  }
}

export interface OpcoesRun {
  descricao: string;
  tier?: number;
  authorize?: string[];
  repos?: string[];
  dryRun?: boolean;
  /** Só com `dryRun`: faz a classificação REAL (uma chamada ao classificador) em vez de usar o tier padrão. */
  classify?: boolean;
  wait?: boolean;
  /** Teto de chamadas reais neste run, por ferramenta (vale junto com limits.maxRealCallsPerRun; vence o mais restritivo). */
  maxCalls?: PorFerramenta;
  /** Teto de tier neste run, por pista (vale junto com routing.maxTierByLane; vence o mais restritivo). */
  maxTier?: PorFerramenta;
  /** Modo de validação (`--validation`); ausente = `full` (comportamento anterior). */
  validacao?: ModoValidacao;
  /** Plano × diff deste run (`--plan-diff`); sobrepõe `pipeline.planDiffCheck`. */
  planDiff?: ModoPlanDiff;
}

export const MODOS_PLAN_DIFF = ['warn', 'block', 'off'] as const;
export type ModoPlanDiff = (typeof MODOS_PLAN_DIFF)[number];

/** Texto da flag `--plan-diff` em modo; UsoInvalido (exit 1) se não for `warn`, `block` nem `off`. */
export function lerFlagPlanDiff(valor: string | undefined): ModoPlanDiff | undefined {
  if (valor === undefined) return undefined;
  if ((MODOS_PLAN_DIFF as readonly string[]).includes(valor)) return valor as ModoPlanDiff;
  throw new UsoInvalido(`--plan-diff: valor inválido "${valor}" (use ${MODOS_PLAN_DIFF.join(', ')})`);
}

/** Plano × diff gravado na tarefa (ausente = vale a config). */
export function planDiffDoRun(o: Pick<OpcoesRun, 'planDiff'>): { planDiffCheck?: ModoPlanDiff } {
  return o.planDiff ? { planDiffCheck: o.planDiff } : {};
}

/** Texto da flag `--validation` em modo; UsoInvalido (exit 1) se não for `build-only` nem `full`. */
export function lerFlagValidacao(valor: string | undefined): ModoValidacao | undefined {
  if (valor === undefined) return undefined;
  if ((MODOS_VALIDACAO as readonly string[]).includes(valor)) return valor as ModoValidacao;
  throw new UsoInvalido(`--validation: valor inválido "${valor}" (use ${MODOS_VALIDACAO.join(' ou ')})`);
}

/** Modo de validação gravado na tarefa (ausente = `full`). */
export function validacaoDoRun(o: Pick<OpcoesRun, 'validacao'>): { validacao?: ModoValidacao } {
  return o.validacao ? { validacao: o.validacao } : {};
}

/** Texto das flags (`8` ou `claude=8,antigravity=4`) em limites por ferramenta; Error de uso em português se inválido. */
export function lerFlagsDeLimite(maxCalls: string | undefined, maxTier: string | undefined): Pick<OpcoesRun, 'maxCalls' | 'maxTier'> {
  try {
    return {
      ...(maxCalls !== undefined ? { maxCalls: parseLimitePorFerramenta(maxCalls, '--max-calls', 1, 10_000) } : {}),
      ...(maxTier !== undefined ? { maxTier: parseLimitePorFerramenta(maxTier, '--max-tier', 1, 6) } : {}),
    };
  } catch (e) {
    throw new UsoInvalido((e as Error).message);
  }
}

/** Limites do run gravados na tarefa (ausentes = só a config vale). */
export function limitesDoRun(o: Pick<OpcoesRun, 'maxCalls' | 'maxTier'>): { limitesRun?: LimitesRun } {
  if (!o.maxCalls && !o.maxTier) return {};
  return { limitesRun: { ...(o.maxCalls ? { maxCalls: o.maxCalls } : {}), ...(o.maxTier ? { maxTier: o.maxTier } : {}) } };
}

/** Valida as opções contra a config (repos conhecidos, tier 1–6). Lança UsoInvalido. */
export function validarOpcoesRun(cfg: Pick<ResolvedConfig, 'repos'>, o: OpcoesRun): void {
  if (o.descricao.trim() === '') throw new UsoInvalido('a descrição da tarefa não pode ser vazia');
  if (o.tier !== undefined && !(Number.isInteger(o.tier) && o.tier >= 1 && o.tier <= 6)) {
    throw new UsoInvalido('--tier deve ser um inteiro de 1 a 6');
  }
  const conhecidos = Object.keys(cfg.repos);
  for (const [flag, lista] of [['--authorize', o.authorize], ['--repos', o.repos]] as const) {
    const desconhecidos = (lista ?? []).filter((r) => !conhecidos.includes(r));
    if (desconhecidos.length > 0) {
      throw new UsoInvalido(`${flag}: repositório(s) desconhecido(s): ${desconhecidos.join(', ')} (conhecidos: ${conhecidos.join(', ')})`);
    }
  }
}

/** Repos efetivos: `--repos` do usuário vence a classificação; sem nenhum dos dois = todos. */
export function escolherRepos(
  cfg: Pick<ResolvedConfig, 'repos'>,
  usuario: string[] | undefined,
  classificacao: Pick<ResultadoClassificacao, 'repos'> | undefined,
): { repos: string[]; origem: 'usuario' | 'classificacao' | 'todos' } {
  if (usuario && usuario.length > 0) return { repos: [...new Set(usuario)], origem: 'usuario' };
  if (classificacao && classificacao.repos.length > 0) return { repos: classificacao.repos, origem: 'classificacao' };
  return { repos: Object.keys(cfg.repos), origem: 'todos' };
}

/** Código de saída da CLI (02 §8): 0 ok; 2 blocked/needs_user/estacionada; 3 falha interna. */
export function codigoDeSaida(t: Pick<Tarefa, 'status'>): number {
  if (t.status === 'done') return 0;
  if (t.status === 'failed') return 3;
  return 2;
}

/** Mensagem final de uma execução, em português, para o terminal. */
export function mensagemFinal(t: Tarefa, cfg: Pick<ResolvedConfig, 'stateDir'>): string[] {
  const pasta = pastaTarefa(cfg.stateDir, t.id);
  const linhas = [`Tarefa ${t.id}: ${t.status}${t.motivo ? ` (${t.motivo})` : ''}`];
  if (t.status === 'done' && t.dryRun) linhas.push(`Dry-run: nenhuma CLI foi chamada. Handoffs gravados em ${pasta}`);
  else if (t.status === 'done') linhas.push('Concluída: REVIEW STATUS: APPROVED e TEST STATUS: PASSED. As alterações estão na worktree da pista, para você revisar e commitar.');
  if (t.status === 'waiting_lane') {
    if (t.detalhe) linhas.push(t.detalhe);
    linhas.push('Estacionada: a pista não está disponível (' + (t.motivo ?? 'ocupada') + '). Resolva o motivo (worktree suja: commite ou descarte as alterações; cooldown: espere; pista presa por tarefa interrompida: "orchestra lane release <pista>") e use "orchestra resume ' + t.id + '" (ou --wait).');
  }
  if (t.status === 'waiting_lock') linhas.push('Estacionada: lock de recurso em uso. Rode "orchestra resume ' + t.id + '" quando for liberado (ou use --wait).');
  if (t.status === 'needs_user' || t.status === 'blocked' || t.status === 'failed') {
    if (t.detalhe) linhas.push(t.detalhe);
    linhas.push(`Veja o motivo e os detalhes: orchestra logs ${t.id}`);
    if (t.motivo === 'scope_violation') {
      const patch = t.safetyPatches?.[t.safetyPatches.length - 1];
      if (patch) linhas.push(`Patch de segurança: ${patch}`, `Como restaurar manualmente: ${join(patch, 'RESTAURAR.md')} (o orquestrador não desfaz nada)`);
    }
    linhas.push(`Depois de resolver: orchestra resume ${t.id}`);
  }
  // Dry-run não gera summary.md (pendência 26): não imprime o caminho de um arquivo que não existe.
  if (!t.dryRun) linhas.push(`Resumo: ${join(pasta, 'summary.md')}`);
  return linhas;
}

const PAPEIS: PapelPipeline[] = ['planner', 'developer', 'reviewer', 'tester'];

/** Dry-run: grava os handoffs de cada papel (iteração 1) sem chamar CLI nem ocupar pista/lock. */
async function executarDryRun(cfg: ResolvedConfig, t: Tarefa): Promise<Tarefa> {
  const marcador = '(será produzido pelo Planner durante a execução real; este é um dry-run)';
  for (const papel of PAPEIS) {
    const comandos = comandosParaTarefa(cfg, t.route!.lane, t.repos, papel, t.validacao);
    const recomendados = comandosRecomendadosParaTarefa(cfg, t.route!.lane, t.repos, papel);
    const h = montarHandoff({
      papel,
      iter: 1,
      taskId: t.id,
      descricao: t.description,
      lane: t.route!.lane,
      cfg,
      autorizacoes: t.authorizations ?? [],
      ...(t.repos && t.repos.length > 0 ? { repos: t.repos } : {}),
      ...(comandos ? { comandos: comandos.formas } : {}),
      ...(recomendados ? { comandosRecomendados: recomendados } : {}),
      ...(t.validacao ? { validacao: t.validacao } : {}),
      ...(papel === 'planner' ? { comandosDoTester: comandosDoTesterParaTarefa(cfg, t.route!.lane, t.repos, t.validacao) ?? [] } : { plano: marcador }),
      recentes: {},
    });
    const caminho = await gravarHandoff(cfg.stateDir, t.id, 1, papel, h.texto);
    await registrarEvento(cfg.stateDir, t.id, { event: 'dry_run_handoff', role: papel, caminho, tamanho: h.tamanho });
  }
  return atualizarTarefa(cfg.stateDir, t.id, { status: 'done', motivo: 'dry_run', pid: null }, 'dry_run_finished');
}

/**
 * `orchestra run`: cria a tarefa, classifica, roteia, espera a pista e executa o pipeline.
 * `--dry-run` não chama nenhuma CLI (nem o classificador): usa `--tier` ou o tier padrão da config.
 */
export async function executarRun(cfg: ResolvedConfig, opts: OpcoesRun, deps: DepsPipeline): Promise<Tarefa> {
  validarOpcoesRun(cfg, opts);
  const criada = await criarTarefa(cfg.stateDir, opts.descricao);
  await atualizarTarefa(cfg.stateDir, criada.id, {
    pid: process.pid,
    authorizations: [...new Set(opts.authorize ?? [])],
    forcedTier: opts.tier ?? null,
    dryRun: opts.dryRun === true,
    wait: opts.wait === true,
    ...limitesDoRun(opts),
    ...validacaoDoRun(opts),
    ...planDiffDoRun(opts),
    ...(opts.repos && opts.repos.length > 0 ? { repos: [...new Set(opts.repos)], reposOrigem: 'usuario' as const } : {}),
  });
  if (opts.dryRun) {
    await classificarERotear(cfg, criada.id, deps, { semChamada: opts.classify !== true });
    return executarDryRun(cfg, (await lerTarefa(cfg.stateDir, criada.id))!);
  }
  return continuarTarefa(cfg, criada.id, deps);
}

/** Classifica (se ainda não foi) e define rota e repos. No dry-run não há chamada: tier forçado ou padrão. */
export async function classificarERotear(cfg: ResolvedConfig, id: string, deps: DepsPipeline, opts: { semChamada?: boolean } = {}): Promise<Tarefa> {
  const t = (await lerTarefa(cfg.stateDir, id))!;
  await atualizarTarefa(cfg.stateDir, id, { status: 'classifying', motivo: null }, 'classifying');
  let c: ResultadoClassificacao;
  if (opts.semChamada && t.forcedTier == null) {
    c = {
      tier: cfg.routing.defaultTier,
      origem: 'fallback',
      repos: [],
      needsSchemaChange: false,
      crossRepo: false,
      rationale: 'dry-run: classificador não chamado; usado o tier padrão',
      pisosAplicados: [],
      reposDescartados: [],
      reprompts: 0,
      motivoFallback: 'dry-run',
    };
  } else {
    // A chamada ao classificador também é uma chamada real: conta para o teto da ferramenta (sem bloqueá-la).
    const baseProvider = deps.providers[cfg.classifier.provider];
    const provider: Provider = {
      id: baseProvider.id,
      run: async (req) => {
        const atual = (await lerTarefa(cfg.stateDir, id))!;
        const base = atual.chamadasReais ?? { claude: 0, antigravity: 0 };
        await atualizarTarefa(cfg.stateDir, id, { chamadasReais: { ...base, [baseProvider.id]: base[baseProvider.id] + 1 } });
        return baseProvider.run(req);
      },
    };
    c = await classificar({
      descricao: t.description,
      cfg,
      provider,
      ...(t.forcedTier != null ? { tierForcado: t.forcedTier } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
  }
  if (deps.signal?.aborted) {
    // Interrompida durante a classificação: não grava a rota de fallback (o resultado foi só o cancelamento).
    return atualizarTarefa(cfg.stateDir, id, { status: 'needs_user', motivo: 'interrupted', pid: null }, 'classify_interrupted');
  }
  await escreverAtomico(join(pastaTarefa(cfg.stateDir, id), 'classification.json'), JSON.stringify(c, null, 2) + '\n');
  const rota = resolverRota(cfg, c.tier);
  const usuario = t.reposOrigem === 'usuario' ? t.repos : undefined;
  const { repos, origem } = escolherRepos(cfg, usuario, c);
  return atualizarTarefa(
    cfg.stateDir,
    id,
    {
      classification: c as unknown as Record<string, unknown>,
      route: rotaParaTarefa(rota),
      repos,
      reposOrigem: origem,
      stage: 'planner',
      iteration: 1,
      lastStatus: { review: null, test: null },
      reviewValid: false,
    },
    'classified',
  );
}

/** Do estado salvo até o fim: classificação (se faltar), pista, pipeline. Usado por `run` e `resume`. */
export async function continuarTarefa(cfg: ResolvedConfig, id: string, deps: DepsPipeline): Promise<Tarefa> {
  await atualizarTarefa(cfg.stateDir, id, { pid: process.pid, motivo: null });
  let t = (await lerTarefa(cfg.stateDir, id))!;
  if (!t.route) {
    t = await classificarERotear(cfg, id, deps);
    if (!t.route) return t; // interrompida na classificação
    await registrarEvento(cfg.stateDir, id, {
      event: 'routed',
      tier: t.route!.tier,
      provider: t.route!.provider,
      model: t.route!.model,
      effort: t.route!.effort,
      lane: t.route!.lane,
      repos: t.repos,
      reposOrigem: t.reposOrigem,
    });
  }
  const espera = await adquirirPistaDaTarefa(cfg, id, t.route!.lane, deps);
  if (espera) return encerrarTarefa(cfg, id, deps, espera);
  return executarPipeline(cfg, id, deps);
}

/** Estados dos quais `resume` pode retomar. */
const RETOMAVEIS = new Set(['needs_user', 'blocked', 'failed', 'waiting_lane', 'waiting_lock', 'queued', 'classifying']);

/**
 * `orchestra resume <id>`: retoma do estágio salvo. Tarefa ativa cujo processo morreu é primeiro
 * marcada `interrupted` (recuperação do M5) e então retomada.
 */
export async function retomarTarefa(cfg: ResolvedConfig, id: string, deps: DepsPipeline, opts: { wait?: boolean } = {}): Promise<Tarefa> {
  await recuperarInterrompidas(cfg);
  const t = await lerTarefa(cfg.stateDir, id);
  if (!t) throw new UsoInvalido(`tarefa ${id} não encontrada`);
  if (t.status === 'done' || t.status === 'cancelled') throw new UsoInvalido(`tarefa ${id} já terminou (${t.status}); nada a retomar`);
  if (t.pid !== null && t.pid !== process.pid && processoVivo(t.pid)) {
    throw new UsoInvalido(`tarefa ${id} está em execução (pid ${t.pid})`);
  }
  if (!RETOMAVEIS.has(t.status)) throw new UsoInvalido(`tarefa ${id} não pode ser retomada no estado ${t.status}`);
  if (t.dryRun) throw new UsoInvalido(`tarefa ${id} foi um dry-run; rode "orchestra run" sem --dry-run`);
  if (t.motivo === 'max_iterations') {
    throw new UsoInvalido(`tarefa ${id} esgotou as iterações (max_iterations); revise o resultado na worktree e abra uma nova tarefa`);
  }
  if (opts.wait !== undefined) await atualizarTarefa(cfg.stateDir, id, { wait: opts.wait });
  await registrarEvento(cfg.stateDir, id, { event: 'resumed', deStatus: t.status, motivo: t.motivo, stage: t.stage ?? null, iteration: t.iteration ?? null });
  return continuarTarefa(cfg, id, deps);
}
