import type { ResolvedConfig } from '../config/load.js';
import { processoVivo } from './locks.js';
import { atualizarTarefa, ESTADOS_ATIVOS, listarTarefas, tarefaEstacionada, type Tarefa } from './state.js';

/**
 * Recuperação após crash (M5). Uma tarefa em estado ativo cujo processo não existe mais
 * (ou que nunca registrou um pid) vira `needs_user` com motivo `interrupted`.
 * A pista NÃO é liberada automaticamente: ela continua ocupada até `orchestra lane release`,
 * para que o usuário veja a interrupção antes de a pista voltar a aceitar tarefas.
 * Nunca reexecuta processos órfãos (01 §7).
 */
export async function recuperarInterrompidas(cfg: Pick<ResolvedConfig, 'stateDir'>): Promise<Tarefa[]> {
  const recuperadas: Tarefa[] = [];
  for (const t of await listarTarefas(cfg.stateDir)) {
    if (!ESTADOS_ATIVOS.has(t.status)) continue;
    if (tarefaEstacionada(t)) continue; // esperando pista/lock de propósito, sem processo
    if (t.pid !== null && processoVivo(t.pid)) continue;
    recuperadas.push(
      await atualizarTarefa(
        cfg.stateDir,
        t.id,
        { status: 'needs_user', motivo: 'interrupted', pid: null },
        'recovered_interrupted',
      ),
    );
  }
  return recuperadas;
}
