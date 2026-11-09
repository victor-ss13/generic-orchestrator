import type { ResolvedConfig } from '../config/load.js';
import { PROVIDERS, type ProviderId } from '../config/schema.js';
import { lerPistas, verificarWorktrees, type EstadoPista } from './lanes.js';
import { recuperarInterrompidas } from './recovery.js';
import { listarTarefas, type Evento, type Tarefa } from './state.js';

const ROTULO_PISTA: Record<ProviderId, string> = { claude: 'claude', antigravity: 'antigravity' };

/** Detalhe de uma pista (sem o nome), com o alerta de tarefa interrompida quando houver. */
export function detalhePista(lane: ProviderId, estado: EstadoPista, tarefas: Tarefa[]): string {
  if (estado.status === 'idle') {
    const cool = estado.cooldownUntil && Date.parse(estado.cooldownUntil) > Date.now() ? ` (cooldown até ${estado.cooldownUntil})` : '';
    return `livre${cool}`;
  }
  const t = tarefas.find((x) => x.id === estado.taskId);
  const situacao = t ? `${t.status}` : 'tarefa não encontrada';
  const alerta =
    t?.status === 'needs_user' && t.motivo === 'interrupted'
      ? `  ⚠ tarefa interrompida: rode "orchestra lane release ${lane}" para liberar`
      : '';
  return `ocupada pela tarefa ${estado.taskId} (${situacao}, desde ${estado.since})${alerta}`;
}

/** Linhas do `orchestra status`: pistas e tarefas recentes. Recupera órfãos antes de mostrar. */
export async function linhasStatus(cfg: ResolvedConfig): Promise<string[]> {
  await recuperarInterrompidas(cfg);
  const pistas = await lerPistas(cfg);
  const tarefas = await listarTarefas(cfg.stateDir);
  const out: string[] = ['Pistas:'];
  for (const p of PROVIDERS) out.push(`  ${ROTULO_PISTA[p].padEnd(12)}${detalhePista(p, pistas.lanes[p], tarefas)}`);
  out.push('', 'Tarefas recentes:');
  if (tarefas.length === 0) out.push('  (nenhuma)');
  for (const t of tarefas.slice(0, 20)) {
    const motivo = t.motivo ? ` [${t.motivo}]` : '';
    out.push(`  ${t.id}  ${t.status.padEnd(12)}${motivo}  ${t.description}`);
  }
  return out;
}

/** Linhas do `orchestra lane status`: estado de uma pista e situação de cada worktree (somente leitura). */
export async function linhasLaneStatus(cfg: ResolvedConfig, lane: ProviderId): Promise<string[]> {
  await recuperarInterrompidas(cfg);
  const estado = (await lerPistas(cfg)).lanes[lane];
  const tarefas = await listarTarefas(cfg.stateDir);
  const out = [`Pista ${lane}: ${detalhePista(lane, estado, tarefas)}`];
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
