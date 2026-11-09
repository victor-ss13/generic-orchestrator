/** Um problema encontrado na configuração, com o caminho do campo afetado. */
export interface ConfigIssue {
  /** Caminho no JSON, por exemplo `repos.backend.worktrees.claude`. Vazio para problemas globais. */
  path: string;
  message: string;
}

/**
 * Erro de configuração. Carrega todos os problemas de uma vez,
 * para que o usuário corrija em um passo só.
 */
export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[], source?: string) {
    const cabecalho = source ? `configuração inválida (${source}):` : 'configuração inválida:';
    const linhas = issues.map((i) => `  - ${i.path ? `${i.path}: ` : ''}${i.message}`);
    super([cabecalho, ...linhas].join('\n'));
    this.name = 'ConfigError';
    this.issues = issues;
  }
}
