import { ESTADOS_ATIVOS, atualizarTarefa, listarTarefas, registrarEvento, type Tarefa } from './state.js';

/**
 * Aviso de sobreposição (M8, advisory): duas tarefas ativas em pistas diferentes que preveem alterar o mesmo
 * arquivo do mesmo repo lógico. SÓ avisa (status e summary.md); nunca bloqueia nem muda a ordem de nada.
 */

export interface Sobreposicao {
  outraId: string;
  outraLane: string;
  repos: string[];
  arquivos: string[];
}

/** Normaliza um caminho previsto no plano para comparação (barras, `./`, caixa). */
export function normalizarCaminhoPrevisto(c: string): string {
  return c
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
    .toLowerCase();
}

/** Sobreposições de `a` com as tarefas `outras` (pura, para teste). */
export function calcularSobreposicoes(a: Tarefa, outras: Tarefa[]): Sobreposicao[] {
  const meus = new Set(a.arquivosPrevistos ?? []);
  const meusRepos = new Set(a.repos ?? []);
  const lista: Sobreposicao[] = [];
  if (meus.size === 0 || !a.route) return lista;
  for (const o of outras) {
    if (o.id === a.id || !o.route || o.route.lane === a.route.lane) continue; // mesma pista é serializada: sem conflito
    if (!ESTADOS_ATIVOS.has(o.status)) continue;
    const repos = (o.repos ?? []).filter((r) => meusRepos.has(r));
    if (repos.length === 0) continue;
    const arquivos = (o.arquivosPrevistos ?? []).filter((f) => meus.has(f));
    if (arquivos.length === 0) continue;
    lista.push({ outraId: o.id, outraLane: o.route.lane, repos, arquivos });
  }
  return lista;
}

function texto(id: string, s: Sobreposicao): string {
  return `Sobreposição prevista com a tarefa ${s.outraId} (pista ${s.outraLane}) em ${s.repos.join(', ')}: ${s.arquivos.join(', ')}. ` +
    `Só um aviso: nada foi bloqueado; revise a ordem de commit/merge (tarefa ${id}).`;
}

/**
 * Compara a tarefa (que acabou de ter o plano lido) com as outras tarefas ativas e grava o aviso nas DUAS
 * (para aparecer no status e no summary.md de ambas). Devolve as sobreposições encontradas.
 */
export async function registrarSobreposicoes(stateDir: string, id: string): Promise<Sobreposicao[]> {
  const todas = await listarTarefas(stateDir);
  const eu = todas.find((t) => t.id === id);
  if (!eu) return [];
  const achadas = calcularSobreposicoes(eu, todas);
  for (const s of achadas) {
    const outra = todas.find((t) => t.id === s.outraId)!;
    for (const [alvo, msg] of [
      [eu, texto(eu.id, s)],
      [outra, texto(outra.id, { ...s, outraId: eu.id, outraLane: eu.route!.lane })],
    ] as const) {
      const atual = (await listarTarefas(stateDir)).find((t) => t.id === alvo.id);
      const avisos = atual?.avisos ?? [];
      if (avisos.includes(msg)) continue;
      await atualizarTarefa(stateDir, alvo.id, { avisos: [...avisos, msg] });
      await registrarEvento(stateDir, alvo.id, { event: 'overlap_warning', com: alvo.id === eu.id ? s.outraId : eu.id, repos: s.repos, arquivos: s.arquivos });
    }
  }
  return achadas;
}
