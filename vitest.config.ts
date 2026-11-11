import { defineConfig } from 'vitest/config';
import { ARQUIVOS_LENTOS, baseTest, excluirPadrao, TODOS_OS_TESTES } from './vitest.shared.js';

/** `npm test`: suíte RÁPIDA (unitários e integração leve). Os lentos ficam em `vitest.slow.config.ts` (`npm run test:slow`). */
export default defineConfig({
  test: {
    ...baseTest,
    include: TODOS_OS_TESTES,
    exclude: [...excluirPadrao, ...ARQUIVOS_LENTOS],
  },
});
