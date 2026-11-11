import { defineConfig } from 'vitest/config';
import { baseTest, excluirPadrao, TODOS_OS_TESTES } from './vitest.shared.js';

/** `npm run test:all`: rápidos e lentos juntos (também usado por `scripts/flaky-loop.mjs`, que escolhe os arquivos). */
export default defineConfig({
  test: {
    ...baseTest,
    include: TODOS_OS_TESTES,
    exclude: excluirPadrao,
  },
});
