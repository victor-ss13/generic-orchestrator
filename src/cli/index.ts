import { createProgram } from './program.js';

// Erros não tratados viram código 3 (falha interna), conforme 02 §8.
createProgram()
  .parseAsync(process.argv)
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`erro interno: ${message}\n`);
    process.exitCode = 3;
  });
