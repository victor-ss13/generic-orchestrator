/* eslint-disable @typescript-eslint/no-explicit-any -- fixture mutável: cada teste altera um campo do workspace */
import { resolve } from 'node:path';

const papel = (c: string, a: string) => ({ claude: { instruction: c }, antigravity: { instruction: a } });

/** Workspace como objeto solto (JSON de entrada), para os testes mutarem campos à vontade. */
export type Workspace = Record<string, any>;

/** Workspace mínimo válido, com `root` absoluto. Cada teste altera só o que precisa. */
export function baseWorkspace(root: string): Workspace {
  return {
    name: 'teste',
    root,
    repos: {
      app: {
        shared: 'app',
        worktrees: { claude: 'app-claude', antigravity: 'app-antigravity' },
      },
    },
    roles: {
      planner: papel('Planner (claude).', 'Planner (agy).'),
      developer: papel('Developer (claude).', 'Developer (agy).'),
      reviewer: papel('Reviewer (claude).', 'Reviewer (agy).'),
      tester: papel('Tester (claude).', 'Tester (agy).'),
    },
  };
}

/** Raiz absoluta que não precisa existir (a validação semântica não toca o disco). */
export function raizFicticia(): string {
  return resolve('/', 'ws-teste');
}
