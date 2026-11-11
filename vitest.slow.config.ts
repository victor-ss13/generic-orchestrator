import { defineConfig } from 'vitest/config';
import { ARQUIVOS_LENTOS, baseTest } from './vitest.shared.js';

/** `npm run test:slow`: só os testes lentos (integração com CLIs falsas, scheduler, pipelines de várias iterações). */
export default defineConfig({
  test: {
    ...baseTest,
    include: [...ARQUIVOS_LENTOS],
  },
});
