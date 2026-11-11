import { relative } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { ehArquivoDeTeste, tirarSnapshot } from './scope-guard.js';

/**
 * Plano × diff por pista (pendência 18, decisão A-5 opção 1): depois do Developer, os arquivos alterados na worktree da
 * pista são comparados com os arquivos previstos nas seções 3 e 4 do PLANO. Não diz QUEM escreveu (não substitui a
 * guarda cruzada, pendência 33); detecta, dentro de cada pista, arquivo fora do plano e arquivo previsto não alterado.
 * Arquivos de teste (`testPathGlobs`) alterados são sempre aceitos.
 */

export interface ResultadoPlanoDiff {
  /** Sem divergência (ou sem lista de arquivos para comparar). */
  ok: boolean;
  /** O plano não trouxe nenhum arquivo: nada a comparar (não é divergência). */
  semLista: boolean;
  /** Alterados que não estão no plano (e não são de teste). */
  extras: string[];
  /** Previstos que não foram alterados. */
  faltando: string[];
}

/** Barras normais, sem `./`, sem barras duplicadas, minúsculas. */
function normalizar(c: string): string {
  return c.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/').toLowerCase();
}

/** Tira do caminho previsto o prefixo da worktree (relativo à raiz do workspace ou absoluto), se houver. */
function semPrefixo(p: string, prefixos: string[]): string {
  for (const pref of prefixos.map(normalizar).filter((x) => x.length > 0)) {
    if (p === pref) return '';
    if (p.startsWith(pref + '/')) return p.slice(pref.length + 1);
  }
  return p;
}

/** O caminho previsto cobre o alterado? Pasta (barra final) cobre o que está dentro; arquivo casa por igualdade ou sufixo de segmento. */
function cobre(prev: string, alt: string): boolean {
  if (prev.endsWith('/')) return alt.startsWith(prev) || alt.includes('/' + prev);
  if (alt === prev || alt.endsWith('/' + prev)) return true;
  return alt.includes('/') && prev.endsWith('/' + alt); // plano com prefixo desconhecido na frente
}

export function compararPlanoDiff(args: { previstos: string[]; alterados: string[]; prefixos: string[]; testPathGlobs: string[] }): ResultadoPlanoDiff {
  if (args.previstos.length === 0) return { ok: true, semLista: true, extras: [], faltando: [] };
  const prev = args.previstos.map((p) => ({ original: p, norm: semPrefixo(normalizar(p), args.prefixos) })).filter((p) => p.norm !== '');
  const alt = args.alterados.map((a) => ({ original: a, norm: normalizar(a) }));
  const extras = alt.filter((a) => !ehArquivoDeTeste(a.original, args.testPathGlobs) && !prev.some((p) => cobre(p.norm, a.norm))).map((a) => a.original);
  const faltando = prev.filter((p) => !alt.some((a) => cobre(p.norm, a.norm))).map((p) => p.original);
  return { ok: extras.length === 0 && faltando.length === 0, semLista: false, extras, faltando };
}

/** Prefixos por que o plano pode começar um caminho: a worktree relativa à raiz e a absoluta, dos repos da tarefa. */
export function prefixosDasWorktrees(cfg: Pick<ResolvedConfig, 'repos' | 'root'>, lane: ProviderId, repos: string[] | undefined): string[] {
  const envolvidos = Object.values(cfg.repos).filter((r) => !repos || repos.length === 0 || repos.includes(r.name));
  return envolvidos.flatMap((r) => {
    const wt = r.worktrees[lane];
    return [wt, relative(cfg.root, wt)];
  });
}

/**
 * Arquivos alterados (status do git, só leitura) nas worktrees da pista dos repos da tarefa, relativos a cada worktree.
 * Inclui não rastreados. Sem o prefixo do repo: a comparação com o plano é por caminho.
 */
export async function arquivosAlteradosDaPista(cfg: Pick<ResolvedConfig, 'repos'>, lane: ProviderId, repos: string[] | undefined): Promise<string[]> {
  const envolvidos = Object.values(cfg.repos).filter((r) => !repos || repos.length === 0 || repos.includes(r.name));
  const todos = new Set<string>();
  for (const r of envolvidos) {
    const snap = await tirarSnapshot(r.worktrees[lane]);
    for (const rel of snap.arquivos.keys()) todos.add(rel);
  }
  return [...todos].sort();
}
