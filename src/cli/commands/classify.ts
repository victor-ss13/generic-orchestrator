import type { Command } from 'commander';
import { loadConfig } from '../../config/load.js';
import { classificar } from '../../core/classifier.js';
import { ConfigError } from '../../core/errors.js';
import { criarProviders } from '../../providers/index.js';

export function registerClassify(program: Command): void {
  program
    .command('classify')
    .description('Apenas classifica uma tarefa e imprime o JSON (usa o classificador real)')
    .argument('<descricao>', 'descrição da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--tier <n>', 'força o tier (1 a 7), sem chamar o classificador')
    .action(async (descricao: string, opts: { workspace?: string; tier?: string }) => {
      let cfg;
      try {
        cfg = await loadConfig(opts.workspace ?? process.cwd());
      } catch (e) {
        if (e instanceof ConfigError) {
          process.stderr.write(`${e.message}\n`);
          process.exitCode = 1;
          return;
        }
        throw e;
      }

      const tierForcado = opts.tier === undefined ? undefined : Number(opts.tier);
      if (tierForcado !== undefined && !(Number.isInteger(tierForcado) && tierForcado >= 1 && tierForcado <= 7)) {
        process.stderr.write('--tier deve ser um inteiro de 1 a 7\n');
        process.exitCode = 1;
        return;
      }

      const providers = criarProviders(cfg);
      const resultado = await classificar({
        descricao,
        cfg,
        provider: providers[cfg.classifier.provider],
        ...(tierForcado !== undefined ? { tierForcado } : {}),
      });
      process.stdout.write(JSON.stringify(resultado, null, 2) + '\n');
      if (resultado.origem === 'fallback') {
        process.stderr.write(`aviso: classificação falhou (${resultado.motivoFallback}); usado o tier padrão.\n`);
      }
    });
}
