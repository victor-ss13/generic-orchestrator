import { basename, resolve } from 'node:path';

/**
 * Gera o orchestra.config.json de exemplo para `init`. Genérico: nomes de exemplo
 * (`app`) e textos a preencher. O exemplo do monorepo .NET + Angular fica em examples/.
 */
export function buildTemplate(workspaceDir: string): Record<string, unknown> {
  const root = resolve(workspaceDir).replace(/\\/g, '/');
  const papel = (instrucaoClaude: string, instrucaoAgy: string) => ({
    claude: { instruction: instrucaoClaude },
    antigravity: { instruction: instrucaoAgy },
  });
  return {
    $schema: './node_modules/generic-orchestrator/schema.json',
    name: basename(resolve(workspaceDir)),
    root,
    stateDir: '.orchestra',
    agentCwd: '.',
    bins: { claude: 'claude', agy: 'agy' },
    repos: {
      app: {
        shared: 'app',
        worktrees: { claude: 'app-claude', antigravity: 'app-antigravity' },
      },
    },
    access: { sharedRequiresAuthorization: true, forbidOppositeSuffix: true, crossLaneGuard: true },
    laneBranches: { claude: 'tasks/claude', antigravity: 'tasks/antigravity' },
    roles: {
      planner: papel('Leia e siga CLAUDE.md (papel Planner). Descreva aqui as regras do projeto.', 'Atue como Planner conforme AGENTS.md.'),
      developer: papel('Atue como Developer conforme as instruções do projeto.', 'Atue como Developer conforme AGENTS.md.'),
      reviewer: papel('Atue como Reviewer (somente leitura).', 'Atue como Reviewer (somente leitura).'),
      tester: papel('Atue como Tester (somente arquivos de teste).', 'Atue como Tester (somente arquivos de teste).'),
    },
    testPathGlobs: ['**/*.test.*', '**/*.spec.*'],
    resources: {},
    schemaRepos: [],
    classifierContext: 'Descreva o projeto em uma frase (usado pelo classificador).',
  };
}
