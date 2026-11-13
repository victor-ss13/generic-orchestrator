import type { Command } from 'commander';
import pc from 'picocolors';
import { loadConfig } from '../../config/load.js';
import { ConfigError } from '../../core/errors.js';
import { PROVIDERS, type ProviderId } from '../../config/schema.js';
import { runDoctor, type Verificacao } from '../../core/doctor.js';

const SIMBOLO: Record<Verificacao['nivel'], string> = {
  ok: pc.green('✔'),
  aviso: pc.yellow('!'),
  erro: pc.red('✖'),
};

export function registerDoctor(program: Command): void {
  program
    .command('doctor')
    .description('Verifica config, binários, worktrees e pistas (somente leitura)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--lane <pista>', 'verifica só a pista pedida (claude ou antigravity): binário e worktrees dela, sem ler a oposta')
    .option('--list-models', 'lista os modelos disponíveis nas CLIs (ainda não implementado)')
    .action(async (opts: { workspace?: string; lane?: string; listModels?: boolean }) => {
      if (opts.lane !== undefined && !(PROVIDERS as readonly string[]).includes(opts.lane)) {
        process.stderr.write('--lane: pista inválida (use claude ou antigravity).\n');
        process.exitCode = 1;
        return;
      }
      if (opts.listModels) {
        process.stderr.write('orchestra doctor --list-models: ainda não implementado.\n');
        process.exitCode = 1;
        return;
      }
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

      const verificacoes = await runDoctor(cfg, opts.lane ? { lane: opts.lane as ProviderId } : {});
      for (const v of verificacoes) {
        const detalhe = v.detalhe ? pc.dim(` — ${v.detalhe}`) : '';
        process.stdout.write(`${SIMBOLO[v.nivel]} ${v.titulo}${detalhe}\n`);
      }
      const erros = verificacoes.filter((v) => v.nivel === 'erro').length;
      const avisos = verificacoes.filter((v) => v.nivel === 'aviso').length;
      process.stdout.write(`\n${erros} erro(s), ${avisos} aviso(s).\n`);
      // 0 = tudo ok; 2 = há problemas no ambiente (02 §8)
      process.exitCode = erros > 0 ? 2 : 0;
    });
}
