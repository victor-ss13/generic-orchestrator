import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command } from 'commander';
import { formatarEvento } from '../../core/visao.js';
import { ESTADOS_FINAIS, lerEventos, lerTarefa, pastaTarefa } from '../../core/state.js';
import { carregarConfig } from '../carregar.js';

const INTERVALO_MS = 1000;

export function registerLogs(program: Command): void {
  program
    .command('logs')
    .description('Mostra os eventos de uma tarefa')
    .argument('<id>', 'id da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--follow', 'acompanha novos eventos até a tarefa terminar (Ctrl+C para sair)')
    .option('--raw', 'mostra os arquivos de saída bruta registrados em runs/<id>/raw/')
    .action(async (id: string, opts: { workspace?: string; follow?: boolean; raw?: boolean }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const tarefa = await lerTarefa(cfg.stateDir, id);
      if (!tarefa) {
        process.stderr.write(`tarefa ${id} não encontrada.\n`);
        process.exitCode = 1;
        return;
      }

      if (opts.raw) {
        const pasta = join(pastaTarefa(cfg.stateDir, id), 'raw');
        let nomes: string[] = [];
        try {
          nomes = await readdir(pasta);
        } catch {
          // sem saída bruta registrada
        }
        if (nomes.length === 0) process.stdout.write('sem saída bruta registrada para esta tarefa.\n');
        for (const nome of nomes) {
          process.stdout.write(`== ${nome} ==\n${await readFile(join(pasta, nome), 'utf8')}\n`);
        }
        return;
      }

      let visto = 0;
      const imprimirNovos = async (): Promise<void> => {
        const eventos = await lerEventos(cfg.stateDir, id);
        for (const e of eventos.slice(visto)) process.stdout.write(formatarEvento(e) + '\n');
        visto = eventos.length;
      };
      await imprimirNovos();

      if (!opts.follow) return;
      // Acompanha até a tarefa atingir um estado final (ou Ctrl+C).
      for (;;) {
        await new Promise((r) => setTimeout(r, INTERVALO_MS));
        await imprimirNovos();
        const atual = await lerTarefa(cfg.stateDir, id);
        if (atual && ESTADOS_FINAIS.has(atual.status)) {
          process.stdout.write(`(tarefa em estado final: ${atual.status})\n`);
          return;
        }
      }
    });
}
