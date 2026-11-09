import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Testes usam CLIs falsas (test/fake-cli); nunca cota real.
    passWithNoTests: false,
  },
});
