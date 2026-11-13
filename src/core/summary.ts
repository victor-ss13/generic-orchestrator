import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import { gitReadonly } from '../git/git.js';
import { tetoDeChamadas } from './limites.js';
import { campoDoBloco, blocoDoRotulo, parseDevReport } from './parsers.js';
import { ROTULOS } from './rotulos.js';
import { escreverAtomico, lerEventos, lerTarefa, pastaTarefa, type Tarefa } from './state.js';

const NN = (n: number): string => String(n).padStart(2, '0');

async function lerOpcional(caminho: string): Promise<string | undefined> {
  try {
    return await readFile(caminho, 'utf8');
  } catch {
    return undefined;
  }
}

/** `git diff --stat HEAD` + arquivos novos (não rastreados) de uma worktree. Somente leitura. */
async function diffDoRepo(dir: string): Promise<string> {
  try {
    const stat = (await gitReadonly(dir, ['diff', '--stat', 'HEAD'])).trim();
    const novos = (await gitReadonly(dir, ['ls-files', '--others', '--exclude-standard', '-z']))
      .split('\0')
      .filter((c) => c.length > 0);
    const partes: string[] = [];
    partes.push(stat === '' ? '(sem alterações em arquivos rastreados)' : stat);
    if (novos.length > 0) partes.push(`Arquivos novos (não rastreados):\n${novos.map((n) => `  ${n}`).join('\n')}`);
    return partes.join('\n');
  } catch (e) {
    return `(não foi possível ler o diff: ${(e as Error).message.split('\n')[0]})`;
  }
}

/** Conteúdo do summary.md (função pura sobre dados já lidos; o disco fica em `escreverResumo`). */
export function montarResumo(args: {
  tarefa: Tarefa;
  detalhe: string | undefined;
  diffs: Array<{ repo: string; dir: string; texto: string }>;
  migracoes: Array<{ iter: number; nome: string }>;
  pendencias: Array<{ iter: number; texto: string }>;
  relatoriosFinais: { dev?: string; review?: string; test?: string };
  avisos: string[];
  /** Teto efetivo de chamadas reais por ferramenta (config + flag do run); ausente = sem teto. */
  tetosChamadas?: { claude?: number | undefined; antigravity?: number | undefined };
}): string {
  const { tarefa: t } = args;
  const rota = t.route;
  const out: string[] = [];
  out.push(`# Resumo da tarefa ${t.id}`, '');
  out.push(`- Descrição: ${t.description}`);
  out.push(`- Situação: **${t.status}**${t.motivo ? ` (${t.motivo})` : ''}`);
  if (args.detalhe) out.push(`- Detalhe: ${args.detalhe}`);
  if (rota) {
    out.push(
      `- Rota final: tier ${rota.tier} — ${rota.provider} / ${rota.model}${rota.effort ? ` (${rota.effort})` : ''}, pista ${rota.lane}${rota.fallbackUsed ? ' — fallback de cota aplicado' : ''}`,
    );
  }
  out.push(`- Iteração: ${t.iteration ?? '-'}; último status — review: ${t.lastStatus?.review ?? '-'}, test: ${t.lastStatus?.test ?? '-'}`);
  if (t.planDiffCheck) out.push(`- Plano × diff: ${t.planDiffCheck} (flag do run)`);
  if (t.validacao) out.push(`- Validação: ${t.validacao}${t.validacao === 'build-only' ? ' (dotnet test negado na pista Claude; só recomendação na pista do Antigravity)' : ''}`);
  out.push(`- Uso: ${t.usage?.calls ?? 0} chamada(s); custo de lista informado pelas CLIs: US$ ${(t.usage?.costUsd ?? 0).toFixed(4)} (não é o consumo do plano)`);
  const reais = t.chamadasReais;
  if (reais) {
    const teto = (f: 'claude' | 'antigravity'): string => {
      const c = args.tetosChamadas?.[f];
      return c === undefined ? 'sem teto' : `teto ${c}`;
    };
    out.push(`- Chamadas reais por ferramenta (inclui reprompts, retentativas e o classificador): claude ${reais.claude} (${teto('claude')}); antigravity ${reais.antigravity} (${teto('antigravity')})`);
  }
  if (t.repos && t.repos.length > 0) out.push(`- Repositórios: ${t.repos.join(', ')} (${t.reposOrigem ?? '?'})`);
  if ((t.authorizations ?? []).length > 0) out.push(`- Pastas compartilhadas autorizadas pelo usuário: ${(t.authorizations ?? []).join(', ')}`);
  out.push('');

  out.push('## Alterações nas worktrees (git diff --stat)', '');
  if (args.diffs.length === 0) out.push('(nenhuma worktree consultada)');
  for (const d of args.diffs) out.push(`### ${d.repo}`, `\`${d.dir}\``, '', '```', d.texto, '```', '');

  out.push('## Migrations', '');
  if (args.migracoes.length === 0) out.push('Nenhuma migration informada nos DEV REPORTs.');
  for (const m of args.migracoes) out.push(`- iteração ${m.iter}: ${m.nome}`);
  out.push('', '> O orquestrador nunca aplica migrations em banco.', '');

  out.push('## Pendências e riscos', '');
  const pend = args.pendencias.filter((p) => p.texto.trim() !== '' && !/^nenhum/i.test(p.texto.trim()));
  if (pend.length === 0 && args.avisos.length === 0) out.push('Nenhuma informada.');
  for (const p of pend) out.push(`- (DEV REPORT, iteração ${p.iter}) ${p.texto.trim().replace(/\n/g, ' ')}`);
  for (const a of args.avisos) out.push(`- ${a}`);
  out.push('');

  out.push('## Negações de permissão', '');
  const negacoes = t.negacoes ?? [];
  if (negacoes.length === 0) out.push('Nenhuma negação de permissão informada pela CLI.');
  for (const n of negacoes) out.push(`- iteração ${n.iter}, ${n.role}: \`${n.tool}\` → \`${n.alvo.replace(/`/g, "'")}\``);
  if (negacoes.length > 0) out.push('', '> Cada item é uma ferramenta que a CLI recusou (`permission_denials`). Compare com a allow-list de Bash do papel.');
  out.push('');

  out.push('## Relatórios finais', '');
  for (const [titulo, texto] of [
    ['DEV REPORT', args.relatoriosFinais.dev],
    ['REVIEW REPORT', args.relatoriosFinais.review],
    ['TEST REPORT', args.relatoriosFinais.test],
  ] as const) {
    out.push(`### ${titulo}`, '', texto ? texto.trim() : '(não gerado)', '');
  }
  return out.join('\n');
}

/** Lê o estado da tarefa, consulta o git (somente leitura) e grava `summary.md` em `runs/<id>/`. */
export async function escreverResumo(cfg: ResolvedConfig, taskId: string, detalhe?: string): Promise<string> {
  const t = await lerTarefa(cfg.stateDir, taskId);
  if (!t) throw new Error(`tarefa ${taskId} não encontrada`);
  const base = pastaTarefa(cfg.stateDir, taskId);
  const maxIter = t.iteration ?? 1;

  const diffs: Array<{ repo: string; dir: string; texto: string }> = [];
  if (t.route) {
    const repos = t.repos && t.repos.length > 0 ? t.repos : Object.keys(cfg.repos);
    for (const nome of repos) {
      const repo = cfg.repos[nome];
      if (repo) diffs.push({ repo: nome, dir: repo.worktrees[t.route.lane], texto: await diffDoRepo(repo.worktrees[t.route.lane]) });
    }
  }

  const migracoes: Array<{ iter: number; nome: string }> = [];
  const pendencias: Array<{ iter: number; texto: string }> = [];
  let dev: string | undefined;
  let review: string | undefined;
  let test: string | undefined;
  for (let i = 1; i <= maxIter; i++) {
    const d = await lerOpcional(join(base, `iter-${NN(i)}`, 'dev-report.md'));
    if (d) {
      dev = d;
      const parsed = parseDevReport(d);
      if (parsed?.migracao) migracoes.push({ iter: i, nome: parsed.migracao });
      const bloco = blocoDoRotulo(d, ROTULOS.devReport);
      const riscos = bloco ? campoDoBloco(bloco, 'Riscos/pendências') : undefined;
      if (riscos) pendencias.push({ iter: i, texto: riscos });
    }
    review = (await lerOpcional(join(base, `iter-${NN(i)}`, 'review-report.md'))) ?? review;
    test = (await lerOpcional(join(base, `iter-${NN(i)}`, 'test-report.md'))) ?? test;
  }

  const avisos: string[] = [];
  const eventos = await lerEventos(cfg.stateDir, taskId);
  for (const e of eventos) {
    if (e.event === 'fallback_applied') {
      avisos.push(
        `Fallback de cota aplicado: ${JSON.stringify((e.de as { model?: string } | undefined)?.model)} → ${JSON.stringify((e.para as { model?: string } | undefined)?.model)}. ` +
          `O trabalho parcial da pista de origem NÃO foi levado para a nova pista; ele continua na worktree antiga.`,
      );
    } else if (e.event === 'escalated') {
      avisos.push(`Escalada na iteração ${String(e.iter)}: ${JSON.stringify((e.de as { model?: string; effort?: string })?.effort ?? null)} → ${JSON.stringify((e.para as { model?: string; effort?: string })?.model)} (${JSON.stringify((e.para as { effort?: string })?.effort ?? null)}).`);
    } else if (e.event === 'scope_violation') {
      avisos.push(`VIOLAÇÃO DE ESCOPO: ${JSON.stringify(e.violacoes)}${e.patch ? ` — patch de segurança: ${String(e.patch)}` : ''}`);
    } else if (e.event === 'tier_ceiling' || e.event === 'call_cap_reached' || e.event === 'repeated_failure') {
      avisos.push(`Parada por limite (${e.event}): ${JSON.stringify(e)}`);
    } else if (e.event === 'eol_mismatch') {
      avisos.push(`EOL (iteração ${String(e.iter)}): ${String(e.arquivo)} usa ${String(e.esperado)}, mas ${String(e.divergentes)} de ${String(e.adicionadas)} linha(s) adicionada(s) usam o outro`);
    } else if (e.event === 'plan_diff_mismatch') {
      avisos.push(`Plano × diff (iteração ${String(e.iter)}, modo ${String(e.modo)}): fora do plano: ${JSON.stringify(e.extras)}; previstos e não alterados: ${JSON.stringify(e.faltando)}`);
    } else if (e.event === 'migration_sem_lock_no_plano' || e.event === 'migration_sem_repo_de_schema') {
      avisos.push(`Atenção (migration): ${e.event}`);
    }
  }
  const checagens = eventos.filter((e) => e.event === 'cross_lane_guard_checked');
  if (checagens.length > 0) {
    const dif = checagens.reduce((n, e) => n + Number(e.diferencas ?? 0), 0);
    avisos.push(`Guarda cruzada (outra pista): ${checagens.length} verificação(ões) antes/depois de chamadas; ${dif === 0 ? 'nenhuma diferença' : `${dif} DIFERENÇA(S)`}.`);
  }
  for (const a of t.avisos ?? []) avisos.push(a);
  if ((t.safetyPatches ?? []).length > 0) {
    avisos.push(`${t.safetyPatches!.length} patch(es) de segurança salvo(s) em ${join(base, 'safety')} (antes de papéis somente leitura).`);
  }

  const texto = montarResumo({
    tetosChamadas: { claude: tetoDeChamadas(cfg.limits.maxRealCallsPerRun, t.limitesRun, 'claude'), antigravity: tetoDeChamadas(cfg.limits.maxRealCallsPerRun, t.limitesRun, 'antigravity') },
    tarefa: t,
    detalhe,
    diffs,
    migracoes,
    pendencias,
    relatoriosFinais: {
      ...(dev ? { dev } : {}),
      ...(review ? { review } : {}),
      ...(test ? { test } : {}),
    },
    avisos,
  });
  const caminho = join(base, 'summary.md');
  await escreverAtomico(caminho, texto);
  return caminho;
}
