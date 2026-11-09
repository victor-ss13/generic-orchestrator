import type { ResolvedConfig } from '../config/load.js';
import { ESTADOS_FINAIS, lerEventos, lerTarefa, tarefaEstacionada } from './state.js';
import { formatarEvento } from './visao.js';

export interface OpcoesAcompanhar {
  cfg: Pick<ResolvedConfig, 'stateDir'>;
  id: string;
  saida: (linha: string) => void;
  /** Intervalo de leitura. */
  intervaloMs?: number;
  /** Ctrl+C / encerramento. */
  signal?: AbortSignal;
  /** Quando false, imprime o que existe e volta (sem `--follow`). */
  seguir: boolean;
}

/**
 * `orchestra logs <id> [--follow]`: imprime os eventos e, com `seguir`, continua lendo novos eventos
 * enquanto a tarefa está ativa. Termina quando a tarefa chega a um estado final ou fica estacionada
 * (esperando pista/lock sem processo: ninguém mais escreve eventos). Devolve o status final observado.
 */
export async function acompanharLogs(o: OpcoesAcompanhar): Promise<string | undefined> {
  let visto = 0;
  const imprimirNovos = async (): Promise<void> => {
    const eventos = await lerEventos(o.cfg.stateDir, o.id);
    for (const e of eventos.slice(visto)) o.saida(formatarEvento(e));
    visto = eventos.length;
  };
  await imprimirNovos();
  if (!o.seguir) return undefined;

  const intervalo = o.intervaloMs ?? 1000;
  for (;;) {
    // Lê o estado ANTES dos eventos: eventos gravados antes da mudança de estado nunca se perdem.
    const t = await lerTarefa(o.cfg.stateDir, o.id);
    await imprimirNovos();
    if (t && (ESTADOS_FINAIS.has(t.status) || tarefaEstacionada(t))) {
      o.saida(`(tarefa em estado ${tarefaEstacionada(t) ? 'estacionado' : 'final'}: ${t.status}${t.motivo ? ` — ${t.motivo}` : ''})`);
      return t.status;
    }
    if (o.signal?.aborted) return undefined;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, intervalo);
      function done(): void {
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', done);
        resolve();
      }
      o.signal?.addEventListener('abort', done, { once: true });
    });
    if (o.signal?.aborted) return undefined;
  }
}
