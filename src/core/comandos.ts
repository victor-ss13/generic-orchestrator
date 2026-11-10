import { resolve } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { comandosDoPapel, type ComandosDoPapel, type PapelClaude } from '../providers/hardening.js';

/**
 * Comandos Bash permitidos a um papel numa tarefa: regras do `--settings` e formas exatas do handoff,
 * geradas JUNTAS (o handoff nunca promete um comando que a allow-list não cobre).
 *
 * Só a pista do Claude tem allow-list (o `agy` não tem hardening efetivo): para as demais, `undefined`.
 * Worktrees = as dos repos da tarefa na pista (as mesmas de "Pastas permitidas"); solutions = `repos.<r>.solution`
 * da config, resolvida na worktree da pista. Sem `solution`, o repo não ganha comandos dotnet.
 */
export function comandosParaTarefa(
  cfg: Pick<ResolvedConfig, 'repos'>,
  lane: ProviderId,
  repos: string[] | undefined,
  papel: PapelClaude,
): ComandosDoPapel | undefined {
  if (lane !== 'claude') return undefined;
  const todos = Object.values(cfg.repos);
  const envolvidos = repos && repos.length > 0 ? todos.filter((r) => repos.includes(r.name)) : todos;
  return comandosDoPapel(papel, {
    worktrees: envolvidos.map((r) => r.worktrees[lane]),
    solucoes: envolvidos.filter((r) => r.solution).map((r) => resolve(r.worktrees[lane], r.solution!)),
  });
}
