import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { ROTULOS } from './rotulos.js';
import { pastaTarefa } from './state.js';

export type PapelPipeline = 'planner' | 'developer' | 'reviewer' | 'tester';

/**
 * Orçamento do prompt. O agy recebe o prompt por argv e o Windows limita a linha de comando
 * (~32 mil caracteres); 24 mil deixa folga para os demais argumentos. Ver pendência do prompt por arquivo.
 */
export const ORCAMENTO_PADRAO = 24_000;

export class HandoffGrandeDemais extends Error {
  readonly tamanho: number;
  readonly orcamento: number;
  constructor(tamanho: number, orcamento: number) {
    super(
      `handoff com ${tamanho} caracteres excede o orçamento de ${orcamento}: o plano ou os relatórios mais recentes são grandes demais. ` +
        `Reduza o plano (ou o relatório da última iteração); os relatórios antigos já são omitidos.`,
    );
    this.name = 'HandoffGrandeDemais';
    this.tamanho = tamanho;
    this.orcamento = orcamento;
  }
}

export interface EntradasHandoff {
  papel: PapelPipeline;
  iter: number;
  taskId: string;
  descricao: string;
  lane: ProviderId;
  cfg: ResolvedConfig;
  /** Nomes dos repos com pasta compartilhada liberada pelo usuário nesta tarefa. */
  autorizacoes: string[];
  /** Texto do PLANO (obrigatório a partir do Developer). */
  plano?: string;
  /** Relatórios mais recentes (nunca cortados). Por padrão rotulados com a iteração anterior (`iter - 1`). */
  recentes: { dev?: string; review?: string; test?: string };
  /** Iteração de cada relatório recente, quando não for `iter - 1` (ex.: o Reviewer lê o DEV REPORT da própria iteração). */
  iterRecentes?: { dev?: number; review?: number; test?: number };
  /** Repos lógicos da tarefa: só as worktrees deles entram em "Pastas permitidas". Padrão: todos. */
  repos?: string[];
  /** Formas exatas dos comandos Bash permitidos (só pista do Claude); vira a seção "Comandos permitidos". */
  comandos?: string[];
  /** Formas recomendadas (pista do Antigravity, sem allow-list); vira a seção "Comandos recomendados". */
  comandosRecomendados?: string[];
  /** Só no Planner: comandos que o Tester terá nesta pista (permitidos ou recomendados); vira a regra dos critérios verificáveis. */
  comandosDoTester?: string[];
  /** Texto adicional ao fim (reprompt: o que estava errado na resposta anterior). */
  correcao?: string;
  /** Relatórios de iterações anteriores (podem ser omitidos se o orçamento apertar). */
  antigos?: string[];
  orcamento?: number;
}

export interface HandoffMontado {
  texto: string;
  tamanho: number;
  /** Quantos relatórios antigos foram omitidos. */
  antigosOmitidos: number;
}

/** Bloco de saída exigida por papel (PIPELINE_RULES §6). */
export function saidaExigida(papel: PapelPipeline, iter: number, cfg: Pick<ResolvedConfig, 'planSections'>): string {
  const s = cfg.planSections;
  switch (papel) {
    case 'planner':
      return [
        `PLANO no formato obrigatório: título "# ${ROTULOS.planoTitulo} — <título curto>" e seções numeradas de 1 a 10.`,
        `Seções lidas pelo orquestrador: ${s.alterar} (arquivos a alterar), ${s.criar} (arquivos a criar), ${s.impactoBd} (impacto no BD e migrations), ${s.criteriosAceite} (critérios de aceite), ${s.estrategiaTestes} (estratégia de testes), ${s.foraDeEscopo} (fora de escopo).`,
      ].join('\n');
    case 'developer':
      return `${ROTULOS.devReport} (ITER ${iter})\n- Alterados, Criados, Mudanças, Builds, Migrations, Snapshot EF Core, Findings tratados, Riscos/pendências.`;
    case 'reviewer':
      return `${ROTULOS.reviewReport} (ITER ${iter})\n${ROTULOS.reviewStatus}: APPROVED | REJECTED (última linha de status, exata).`;
    case 'tester':
      return `${ROTULOS.testReport} (ITER ${iter})\n${ROTULOS.testStatus}: PASSED | FAILED (última linha de status, exata).`;
  }
}

/**
 * Seção "Comandos permitidos": as formas exatas que a allow-list do papel cobre. Com `--permission-prompts none`,
 * qualquer outra forma (cd, &&, pipe, outro caminho, PowerShell) é negada e conta para o disjuntor de permissões.
 */
export function secaoComandos(formas: string[] | undefined): string[] {
  if (!formas || formas.length === 0) return [];
  return [
    'Comandos permitidos (somente a ferramenta Bash; a ferramenta PowerShell está bloqueada). Use EXATAMENTE estas formas, um comando por vez, sem cd, sem && ; ou pipes, sem trocar o caminho; qualquer outro comando será negado:',
    ...formas.map((f) => `  - ${f}`),
  ];
}

/**
 * Seção "Comandos recomendados" (pista do Antigravity). Não é aplicada por permissão: o agy não tem allow-list.
 * É orientação para evitar comandos compostos e mudança de diretório.
 */
export function secaoComandosRecomendados(formas: string[] | undefined): string[] {
  if (!formas || formas.length === 0) return [];
  return [
    'Comandos recomendados (recomendação, não imposta por permissão). Use estas formas, um comando por vez; NÃO use cd nem pipes (|), nem encadeie com && ou ;; não troque o caminho:',
    ...formas.map((f) => `  - ${f}`),
  ];
}

/**
 * Regra do Planner (seção 8 do PLANO): critérios de aceite só podem exigir o que o Tester consegue verificar com os
 * comandos que ele terá. Evita o loop "critério não verificável → FAILED → nova iteração" sem liberar mais comandos.
 */
export function secaoCriteriosVerificaveis(formas: string[] | undefined): string[] {
  if (!formas || formas.length === 0) return [];
  return [
    'Critérios de aceite verificáveis: na seção 8 do PLANO escreva SOMENTE critérios que o Tester consegue verificar com os comandos abaixo (os únicos que ele terá). ' +
      'NÃO exija verificações de bytes, BOM, encoding/codificação ou fim de linha, nem nada que dependa de outro comando ou ferramenta; o que não for verificável com estes comandos vai para "Riscos" ou "Fora de escopo", não para os critérios.',
    'Comandos do Tester:',
    ...formas.map((f) => `  - ${f}`),
  ];
}

function linhaAutorizacoes(e: EntradasHandoff): string {
  if (e.autorizacoes.length === 0) return 'nenhuma';
  return e.autorizacoes.map((repo) => `${repo} → ${e.cfg.repos[repo]?.shared ?? '?'}: "autorizado pelo usuário na tarefa ${e.taskId}"`).join('; ');
}

/**
 * Monta o handoff de um papel (02 §6). Orçamento: cabeçalho, plano, relatórios recentes e saída
 * são obrigatórios; relatórios antigos são incluídos inteiros se couberem, senão viram uma linha de
 * resumo. Se o obrigatório não couber, lança HandoffGrandeDemais (nunca corta em silêncio).
 */
export function montarHandoff(e: EntradasHandoff): HandoffMontado {
  const orcamento = e.orcamento ?? ORCAMENTO_PADRAO;
  const cfg = e.cfg;
  const envolvidos = e.repos && e.repos.length > 0 ? Object.values(cfg.repos).filter((r) => e.repos!.includes(r.name)) : Object.values(cfg.repos);
  const pasta = envolvidos.map((r) => r.worktrees[e.lane]);
  const opostas = Object.values(cfg.repos).map((r) => r.worktrees[e.lane === 'claude' ? 'antigravity' : 'claude']);
  const compartilhadas = Object.values(cfg.repos).filter((r) => !e.autorizacoes.includes(r.name));
  const liberadas = Object.values(cfg.repos).filter((r) => e.autorizacoes.includes(r.name)).map((r) => r.name);

  const cabecalho = [
    `# HANDOFF — ${e.papel.toUpperCase()} (ITER ${e.iter})`,
    `Tarefa: ${e.taskId} — ${e.descricao}`,
    `Instrução do papel: ${cfg.roles[e.papel][e.lane].instruction}`,
    `Ferramenta/pista: ${e.lane}`,
    'Pastas permitidas (absolutas):',
    ...pasta.map((p) => `  - ${p}`),
    `Pastas compartilhadas (sem sufixo): ${liberadas.length > 0 ? `liberadas: ${liberadas.join(', ')}; proibidas: ${compartilhadas.filter((r) => !liberadas.includes(r.name)).map((r) => r.name).join(', ') || 'nenhuma'}` : 'proibidas (sem autorização)'}`,
    `Autorizações: ${linhaAutorizacoes(e)}`,
    'Pastas proibidas: pasta(s) do sufixo oposto (não acessar, nem ler, listar ou buscar):',
    ...opostas.map((p) => `  - ${p}`),
    ...secaoComandos(e.comandos),
    ...secaoComandosRecomendados(e.comandosRecomendados),
    ...(e.papel === 'planner' ? secaoCriteriosVerificaveis(e.comandosDoTester) : []),
  ].join('\n');

  const regras =
    'Regras: nunca commit, push, reset, clean, restore ou stash; nunca aplicar migrations em banco; UTF-8 sem BOM; ' +
    'altere apenas o que o plano e a whitelist permitem.';
  const saida = `Saída exigida:\n${saidaExigida(e.papel, e.iter, cfg)}`;

  const partes: string[] = [cabecalho];
  if (e.plano !== undefined) partes.push(`Entradas:\n  PLANO:\n${e.plano}`);
  else partes.push('Entradas:');
  const relatorios: string[] = [];
  const it = (k: 'dev' | 'review' | 'test'): number => e.iterRecentes?.[k] ?? e.iter - 1;
  if (e.recentes.dev) relatorios.push(`  DEV REPORT (ITER ${it('dev')}):\n${e.recentes.dev}`);
  if (e.recentes.review) relatorios.push(`  REVIEW REPORT (ITER ${it('review')}):\n${e.recentes.review}`);
  if (e.recentes.test) relatorios.push(`  TEST REPORT (ITER ${it('test')}):\n${e.recentes.test}`);
  partes.push(...relatorios);

  const correcao = e.correcao ? [`Correção exigida (sua resposta anterior não atendeu ao formato):\n${e.correcao}`] : [];
  const obrigatorio = (extra: string[] = []) => [...partes, ...extra, saida, ...correcao, regras].join('\n\n');

  // Relatórios antigos: inteiros se couberem; senão uma linha de resumo; nunca os recentes.
  const antigos = e.antigos ?? [];
  let antigosOmitidos = 0;
  let textoAntigos: string[] = [];
  if (antigos.length > 0) {
    const inteiros = obrigatorio([`  Relatórios de iterações anteriores:\n${antigos.join('\n')}`]);
    if (inteiros.length <= orcamento) {
      textoAntigos = [`  Relatórios de iterações anteriores:\n${antigos.join('\n')}`];
    } else {
      antigosOmitidos = antigos.length;
      textoAntigos = [`  (${antigosOmitidos} relatório(s) de iterações anteriores omitidos; ver iter-NN/ no estado da tarefa)`];
    }
  }

  const texto = obrigatorio(textoAntigos);
  if (texto.length > orcamento) throw new HandoffGrandeDemais(texto.length, orcamento);
  return { texto, tamanho: texto.length, antigosOmitidos };
}

/** Grava o handoff em `<stateDir>/runs/<id>/iter-NN/handoff-<papel>.md` (fora dos repositórios). */
export async function gravarHandoff(
  stateDir: string,
  taskId: string,
  iter: number,
  papel: PapelPipeline,
  texto: string,
  sufixo = '',
): Promise<string> {
  const dir = join(pastaTarefa(stateDir, taskId), `iter-${String(iter).padStart(2, '0')}`);
  await mkdir(dir, { recursive: true });
  const caminho = join(dir, `handoff-${papel}${sufixo}.md`);
  await writeFile(caminho, texto, 'utf8');
  return caminho;
}
