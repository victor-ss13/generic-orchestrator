import type { ResolvedConfig } from '../config/load.js';
import { PROVIDERS, type ProviderId } from '../config/schema.js';
import { cooldownAtivo, lerPistas, verificarWorktrees, type EstadoPista } from './lanes.js';
import { formatarDuracao } from './cota.js';
import { recuperarInterrompidas } from './recovery.js';
import { listarTarefas, type Evento, type Tarefa } from './state.js';

const ROTULO_PISTA: Record<ProviderId, string> = { claude: 'claude', antigravity: 'antigravity' };

/** Texto do cooldown (horário de término e tempo restante), ou vazio se a pista não está em cooldown. */
export function textoCooldown(estado: EstadoPista, agoraMs: number): string {
  const cd = cooldownAtivo(estado, agoraMs);
  if (!cd) return '';
  const porque = estado.cooldownMotivo ? `; ${estado.cooldownMotivo}` : '';
  return `cooldown até ${cd.toISOString()} (restam ${formatarDuracao(cd.getTime() - agoraMs)}${porque})`;
}

/** Detalhe de uma pista (sem o nome), com o cooldown e o alerta de tarefa interrompida quando houver. */
export function detalhePista(lane: ProviderId, estado: EstadoPista, tarefas: Tarefa[], agoraMs: number = Date.now()): string {
  const cool = textoCooldown(estado, agoraMs);
  if (estado.status === 'idle') return cool ? `livre, ${cool}` : 'livre';
  const t = tarefas.find((x) => x.id === estado.taskId);
  const situacao = t ? `${t.status}` : 'tarefa não encontrada';
  const alerta =
    t?.status === 'needs_user' && t.motivo === 'interrupted'
      ? `  ⚠ tarefa interrompida: rode "orchestra lane release ${lane}" para liberar`
      : '';
  return `ocupada pela tarefa ${estado.taskId} (${situacao}, desde ${estado.since})${cool ? `; ${cool}` : ''}${alerta}`;
}

/** Linhas do `orchestra status`: pistas e tarefas recentes. Recupera órfãos antes de mostrar. */
export async function linhasStatus(cfg: ResolvedConfig, agoraMs: number = Date.now(), opts: { todas?: boolean } = {}): Promise<string[]> {
  await recuperarInterrompidas(cfg);
  const pistas = await lerPistas(cfg);
  const todas = await listarTarefas(cfg.stateDir);
  // Registros de dry-run (pendência 29) ficam escondidos por padrão: `--all` os mostra.
  const tarefas = opts.todas ? todas : todas.filter((t) => !t.dryRun);
  const ocultos = todas.length - tarefas.length;
  const out: string[] = ['Pistas:'];
  for (const p of PROVIDERS) out.push(`  ${ROTULO_PISTA[p].padEnd(12)}${detalhePista(p, pistas.lanes[p], tarefas, agoraMs)}`);
  out.push('', 'Tarefas recentes:');
  if (tarefas.length === 0) out.push('  (nenhuma)');
  for (const t of tarefas.slice(0, 20)) {
    const motivo = t.motivo ? ` [${t.motivo}]` : '';
    out.push(`  ${t.id}  ${t.status.padEnd(12)}${motivo}  ${t.description}`);
    for (const a of t.avisos ?? []) out.push(`      ⚠ ${a}`);
    for (const l of linhasNegacoes(t)) out.push(l);
  }
  if (ocultos > 0) out.push('', `  (${ocultos} registro(s) de dry-run oculto(s); use --all para mostrar, ou "orchestra prune" para limpar)`);
  return out;
}

/** Linhas de aviso das negações de permissão de uma tarefa (vazio se não houve). Mostra até 5; o resto está no summary.md. */
export function linhasNegacoes(t: Pick<Tarefa, 'negacoes'>): string[] {
  const n = t.negacoes ?? [];
  if (n.length === 0) return [];
  const out = [`      ⚠ ${n.length} negação(ões) de permissão da CLI:`];
  for (const x of n.slice(0, 5)) out.push(`          iteração ${x.iter}, ${x.role}: ${x.tool} → ${x.alvo}`);
  if (n.length > 5) out.push(`          … e mais ${n.length - 5} (veja o summary.md e o events.jsonl)`);
  return out;
}

/** Linhas do `orchestra lane status`: estado de uma pista e situação de cada worktree (somente leitura). */
export async function linhasLaneStatus(cfg: ResolvedConfig, lane: ProviderId, agoraMs: number = Date.now()): Promise<string[]> {
  await recuperarInterrompidas(cfg);
  const estado = (await lerPistas(cfg)).lanes[lane];
  const tarefas = await listarTarefas(cfg.stateDir);
  const out = [`Pista ${lane}: ${detalhePista(lane, estado, tarefas, agoraMs)}`];
  for (const w of await verificarWorktrees(cfg, lane)) {
    if (w.erro) out.push(`  ${w.repo}: inacessível (${w.erro.split('\n')[0]})`);
    else if (w.alteracoes.length === 0) out.push(`  ${w.repo}: limpa`);
    else out.push(`  ${w.repo}: suja (${w.alteracoes.length} alteração(ões))`);
  }
  return out;
}

/** Formata um evento para o `orchestra logs`. */
export function formatarEvento(e: Evento): string {
  const hora = e.at.slice(11, 19);
  const detalhes = Object.entries(e)
    .filter(([k]) => k !== 'at' && k !== 'event')
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return `${hora}  ${e.event}${detalhes ? `  ${detalhes}` : ''}`;
}

/** Linhas do `orchestra queue list`: tarefas da fila ainda não encerradas, com o motivo da espera. */
export async function linhasFila(cfg: ResolvedConfig): Promise<string[]> {
  await recuperarInterrompidas(cfg);
  const tarefas = (await listarTarefas(cfg.stateDir)).filter((t) => t.fila).reverse();
  const abertas = tarefas.filter((t) => !['done', 'cancelled', 'failed'].includes(t.status));
  if (abertas.length === 0) return ['(fila vazia)'];
  const out: string[] = [];
  for (const t of abertas) {
    const lane = t.route ? ` pista ${t.route.lane}, tier ${t.route.tier}` : ' (ainda não classificada)';
    const motivo = t.motivo ? ` [${t.motivo}]` : '';
    out.push(`  ${t.id}  ${t.status.padEnd(13)}${lane}${motivo}  ${t.description}`);
  }
  return out;
}
