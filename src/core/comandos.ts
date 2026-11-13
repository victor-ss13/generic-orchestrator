import { resolve } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { comandosDoPapel, type ComandosDoPapel, type PapelClaude } from '../providers/hardening.js';
import type { ModoValidacao } from './validacao.js';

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
  validacao?: ModoValidacao,
): ComandosDoPapel | undefined {
  if (lane !== 'claude') return undefined;
  const todos = Object.values(cfg.repos);
  const envolvidos = repos && repos.length > 0 ? todos.filter((r) => repos.includes(r.name)) : todos;
  const c = comandosDoPapel(papel, {
    worktrees: envolvidos.map((r) => r.worktrees[lane]),
    solucoes: envolvidos.filter((r) => r.solution).map((r) => resolve(r.worktrees[lane], r.solution!)),
  });
  // build-only: `dotnet test` sai da allow-list (regras do --settings) E das formas do handoff, geradas juntas.
  if (validacao === 'build-only') {
    return { regras: c.regras.filter((r) => !r.startsWith('Bash(dotnet test ')), formas: c.formas.filter((f) => !f.startsWith('dotnet test ')), negar: c.negar };
  }
  return c;
}

/**
 * "Comandos recomendados" da pista do Antigravity: as mesmas formas da allow-list do Claude (git -C <worktree>
 * status|diff|log e, para developer/tester, dotnet build <solution absoluta> --no-restore), mas só como RECOMENDAÇÃO:
 * o `agy` não tem allow-list nem hardening efetivo, nada disto é imposto por permissão (o scope guard é a barreira).
 * `dotnet test` fica de fora: a validação padrão da pista é o build. `undefined` para as demais pistas.
 */
export function comandosRecomendadosParaTarefa(
  cfg: Pick<ResolvedConfig, 'repos'>,
  lane: ProviderId,
  repos: string[] | undefined,
  papel: PapelClaude,
): string[] | undefined {
  if (lane !== 'antigravity') return undefined;
  const todos = Object.values(cfg.repos);
  const envolvidos = repos && repos.length > 0 ? todos.filter((r) => repos.includes(r.name)) : todos;
  const c = comandosDoPapel(papel, {
    worktrees: envolvidos.map((r) => r.worktrees[lane]),
    solucoes: envolvidos.filter((r) => r.solution).map((r) => resolve(r.worktrees[lane], r.solution!)),
  });
  return c.formas.filter((f) => !f.startsWith('dotnet test'));
}

/** Comandos que o Tester terá nesta pista (permitidos no Claude; recomendados no Antigravity), para a regra dos critérios do Planner. */
export function comandosDoTesterParaTarefa(
  cfg: Pick<ResolvedConfig, 'repos'>,
  lane: ProviderId,
  repos: string[] | undefined,
  validacao?: ModoValidacao,
): string[] | undefined {
  return comandosParaTarefa(cfg, lane, repos, 'tester', validacao)?.formas ?? comandosRecomendadosParaTarefa(cfg, lane, repos, 'tester');
}
