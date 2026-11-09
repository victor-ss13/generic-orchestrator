import type { Command } from 'commander';
import { ConfigJaExisteError, runInit } from '../../core/init.js';
import { ConfigError } from '../../core/errors.js';

export function registerInit(program: Command): void {
  program
    .command('init')
    .description('Cria um orchestra.config.json de exemplo no workspace')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (opts: { workspace?: string }) => {
      try {
        const { path } = await runInit(opts.workspace ?? process.cwd());
        process.stdout.write(`criado: ${path}\nedite os repos e os textos de papel antes de usar.\n`);
      } catch (e) {
        if (e instanceof ConfigJaExisteError) {
          process.stderr.write(`orchestra init: ${e.message}\n`);
          process.exitCode = 1;
          return;
        }
        if (e instanceof ConfigError) {
          process.stderr.write(`${e.message}\n`);
          process.exitCode = 1;
          return;
        }
        throw e;
      }
    });
}
