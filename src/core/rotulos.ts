/**
 * Rótulos dos relatórios e das linhas de status (02 §7). Os valores seguem o pipeline do workspace
 * (PIPELINE_RULES §6). Mudanças aqui exigem mudança nos prompts dos papéis.
 */
export const ROTULOS = {
  planoTitulo: 'PLANO',
  devReport: 'DEV REPORT',
  reviewReport: 'REVIEW REPORT',
  reviewStatus: 'REVIEW STATUS',
  testReport: 'TEST REPORT',
  testStatus: 'TEST STATUS',
} as const;

/** Rótulos que delimitam blocos de relatório (um bloco termina ao encontrar outro rótulo). */
export const TODOS_ROTULOS: readonly string[] = [
  ROTULOS.devReport,
  ROTULOS.reviewReport,
  ROTULOS.reviewStatus,
  ROTULOS.testReport,
  ROTULOS.testStatus,
];

export const SEVERIDADES = ['BLOCKER', 'MAJOR', 'MINOR', 'NIT'] as const;
export type Severidade = (typeof SEVERIDADES)[number];
