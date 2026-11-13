import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { ROTULOS } from './rotulos.js';
import { pastaTarefa, type PlanDiff } from './state.js';
import type { ModoValidacao } from './validacao.js';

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
  /** Só no Reviewer: divergência plano × diff (arquivos fora do plano e previstos não alterados). */
  planDiff?: PlanDiff | null;
  /** Modo de validação do run; `build-only` gera a seção de restrição em todos os papéis. */
  validacao?: ModoValidacao;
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

/**
 * Seção "Validação (build-only)": derivada do MODO do run (não do texto da tarefa). Na pista do Claude a restrição é
 * imposta por permissão (`dotnet test` negado ao Developer e ao Tester); na do Antigravity é só recomendação (o `agy`
 * não tem allow-list; pendência 23). Nada para `full`/ausente.
 */
export function secaoValidacao(modo: ModoValidacao | undefined, lane: ProviderId, papel: PapelPipeline): string[] {
  if (modo !== 'build-only') return [];
  const base =
    lane === 'claude'
      ? 'Validação (build-only): nesta execução a validação é SOMENTE `dotnet build` da solution; `dotnet test` está negado a todos os papéis e qualquer tentativa será negada e contará para o disjuntor de permissões. Não execute a suíte de testes.'
      : 'Validação (build-only, recomendação NÃO imposta por permissão: o agy não tem allow-list): valide SOMENTE com `dotnet build` da solution; NÃO execute `dotnet test` nem a suíte de testes.';
  const linhas = [base];
  if (papel === 'planner') {
    linhas.push(
      'Critérios de aceite (build-only): na seção 8 do PLANO escreva SOMENTE critérios verificáveis por `dotnet build` e por `git status --porcelain`, `git diff --stat` e `git log --oneline -5`; nenhum critério pode exigir `dotnet test`, testes passando ou a suíte completa (isso vai para "Riscos" ou "Fora de escopo").',
      'Estratégia de testes (seção 9, build-only): o Tester só roda `dotnet build` e os comandos de git de leitura; não planeje `dotnet test`.',
    );
  }
  return linhas;
}

/**
 * Regra do Tester: cada critério do PLANO é avaliado exatamente como está escrito. Um critério "sem falha atribuível
 * aos arquivos alterados" não é reprovado por falhas em outros módulos quando `git diff --stat` mostra que só os
 * arquivos-alvo mudaram; o Tester cita a evidência. Não relaxa nada: item realmente em aberto continua `[ ]` e reprova.
 */
export function secaoRegraLiteral(): string[] {
  return [
    'Regra dos critérios de aceite: avalie CADA critério do PLANO exatamente como está escrito, sem endurecer nem afrouxar a redação. ' +
      'Um critério do tipo "sem falha atribuível aos arquivos alterados" NÃO é reprovado por falhas em outros módulos quando `git diff --stat` mostra que só os arquivos-alvo do plano mudaram: marque `[x]` e CITE a evidência (a saída do `git diff --stat` e o nome do teste que falhou em outros módulos). ' +
      'Se o critério exige mais do que isso (por exemplo "todos os testes passam") e não foi atendido, ele continua `[ ]` (em aberto) e o resultado é FAILED. Cada `[x]` deve trazer a evidência verificada.',
  ];
}

/**
 * Seção "Plano × diff" do Reviewer (aviso do orquestrador, pendência 18): quais arquivos foram alterados fora do plano e
 * quais previstos não foram alterados. Pedido: dizer se cada divergência é justificável (o Reviewer decide).
 */
export function secaoPlanoDiff(pd: PlanDiff | null | undefined): string[] {
  if (!pd || (pd.extras.length === 0 && pd.faltando.length === 0)) return [];
  const lista = (itens: string[]): string => (itens.length > 0 ? itens.join(', ') : '(nenhum)');
  return [
    'Plano × diff (aviso do orquestrador): os arquivos alterados na worktree não batem com os previstos no PLANO. Avalie se cada divergência é justificável e registre no REVIEW REPORT.',
    `  Previstos no plano: ${lista(pd.previstos)}`,
    `  Alterados na worktree: ${lista(pd.alterados)}`,
    `  Alterados fora do plano: ${lista(pd.extras)}`,
    `  Previstos e não alterados: ${lista(pd.faltando)}`,
  ];
}

/**
 * Política de fim de linha (pendência 24), só no Developer: preservar o EOL do arquivo. O orquestrador avisa
 * (`eol_mismatch`, sem bloquear) se as linhas adicionadas divergem do resto do arquivo.
 */
export function secaoEol(papel: PapelPipeline): string[] {
  if (papel !== 'developer') return [];
  return [
    'Fim de linha (EOL): preserve o fim de linha de cada arquivo existente. Se o arquivo usa CRLF, toda linha que você adicionar deve terminar em CRLF; se usa LF, em LF. Não converta o arquivo inteiro. O orquestrador compara o EOL das linhas adicionadas com o das linhas intactas e registra o aviso eol_mismatch (não bloqueia).',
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
    ...secaoValidacao(e.validacao, e.lane, e.papel),
    ...secaoEol(e.papel),
    ...(e.papel === 'reviewer' ? secaoPlanoDiff(e.planDiff) : []),
    ...(e.papel === 'planner' ? secaoCriteriosVerificaveis(e.comandosDoTester) : []),
    ...(e.papel === 'tester' ? secaoRegraLiteral() : []),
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
