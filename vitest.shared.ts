import { configDefaults } from 'vitest/config';

/**
 * Testes LENTOS (pendências 30 e 11): integração com CLIs falsas, vários processos node por teste e esperas de
 * scheduler. Medidos em máquina calma: cada um passa de ~19 s e juntos somam ~950 s; os demais (~35 arquivos) somam ~40 s.
 * `npm test` roda só os rápidos; `npm run test:slow` só os lentos; `npm run test:all` os dois.
 *
 * Mantenha a lista em dia: `test/unit/test-split.test.ts` falha se um item não existir ou se um arquivo de teste
 * novo ficar fora das duas listas (por construção, o resto é "rápido").
 */
export const ARQUIVOS_LENTOS = [
  'test/integration/pipeline.test.ts',
  'test/integration/m10a.test.ts',
  'test/integration/m10a2.test.ts',
  'test/integration/m10b1.test.ts',
  'test/integration/m10b2.test.ts',
  'test/integration/m9.test.ts',
  'test/integration/scheduler.test.ts',
  'test/integration/m7b-ajustes.test.ts',
  'test/integration/m7c-preparos.test.ts',
  'test/integration/lock-stress.test.ts',
] as const;

export const TODOS_OS_TESTES = ['test/**/*.test.ts'];

/** Opções comuns. Os testes usam CLIs falsas (test/fake-cli); nunca cota real. */
export const baseTest = {
  environment: 'node' as const,
  passWithNoTests: false,
};

export const excluirPadrao = [...configDefaults.exclude];
