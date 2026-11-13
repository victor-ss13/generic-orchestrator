import type { Command } from 'commander';
import { linhasStatus } from '../../core/visao.js';
import { listarTarefas, lerTarefa } from '../../core/state.js';
import { carregarConfig } from '../carregar.js';

export function registerStatus(program: Command): void {
  program
    .command('status')
    .description('Mostra pistas e tarefas recentes (recupera tarefas interrompidas)')
    .argument('[id]', 'id de uma tarefa (opcional)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--json', 'saída em JSON')
    .option('--all', 'inclui os registros de dry-run (ocultos por padrão)')
    .action(async (id: string | undefined, opts: { workspace?: string; json?: boolean; all?: boolean }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      if (id) {
        const t = await lerTarefa(cfg.stateDir, id);
        if (!t) {
          process.stderr.write(`tarefa ${id} não encontrada.\n`);
          process.exitCode = 1;
          return;
        }
        process.stdout.write(opts.json ? JSON.stringify(t, null, 2) + '\n' : `${t.id}  ${t.status}  ${t.description}\n`);
        return;
      }
      if (opts.json) {
        process.stdout.write(JSON.stringify((await listarTarefas(cfg.stateDir)).filter((t) => opts.all || !t.dryRun), null, 2) + '\n');
        return;
      }
      process.stdout.write((await linhasStatus(cfg, Date.now(), { todas: opts.all === true })).join('\n') + '\n');
    });
}
