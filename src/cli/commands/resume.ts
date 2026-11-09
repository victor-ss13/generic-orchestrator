import type { Command } from 'commander';
import { codigoDeSaida, mensagemFinal, retomarTarefa, UsoInvalido } from '../../core/run.js';
import { criarProviders } from '../../providers/index.js';
import { carregarConfig } from '../carregar.js';

export function registerResume(program: Command): void {
  program
    .command('resume')
    .description('Reexecuta uma tarefa a partir do estágio salvo (após needs_user, blocked ou interrupção)')
    .argument('<id>', 'id da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--wait', 'espera a pista (ou o lock) ficar livre em vez de estacionar a tarefa')
    .action(async (id: string, opts: { workspace?: string; wait?: boolean }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const ac = new AbortController();
      process.once('SIGINT', () => ac.abort());
      try {
        const t = await retomarTarefa(cfg, id, { providers: criarProviders(cfg), signal: ac.signal }, opts.wait ? { wait: true } : {});
        process.stdout.write(mensagemFinal(t, cfg).join('\n') + '\n');
        process.exitCode = codigoDeSaida(t);
      } catch (e) {
        if (e instanceof UsoInvalido) {
          process.stderr.write(`${e.message}\n`);
          process.exitCode = 1;
          return;
        }
        throw e;
      }
    });
}
