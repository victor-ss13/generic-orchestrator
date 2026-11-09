import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command } from 'commander';
import { acompanharLogs } from '../../core/logs.js';
import { lerTarefa, pastaTarefa } from '../../core/state.js';
import { carregarConfig } from '../carregar.js';

/** Arquivos brutos de uma tarefa: `runs/<id>/raw/` (legado) e `runs/<id>/iter-NN/raw/` (01 §5). */
async function arquivosBrutos(base: string): Promise<Array<{ nome: string; caminho: string }>> {
  const pastas: Array<{ prefixo: string; dir: string }> = [{ prefixo: '', dir: join(base, 'raw') }];
  try {
    for (const nome of (await readdir(base)).filter((n) => /^iter-\d+$/.test(n)).sort()) {
      pastas.push({ prefixo: `${nome}/`, dir: join(base, nome, 'raw') });
    }
  } catch {
    // sem pasta da tarefa
  }
  const out: Array<{ nome: string; caminho: string }> = [];
  for (const p of pastas) {
    try {
      for (const nome of await readdir(p.dir)) out.push({ nome: `${p.prefixo}${nome}`, caminho: join(p.dir, nome) });
    } catch {
      // sem saída bruta nesta pasta
    }
  }
  return out;
}

export function registerLogs(program: Command): void {
  program
    .command('logs')
    .description('Mostra os eventos de uma tarefa')
    .argument('<id>', 'id da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--follow', 'acompanha novos eventos até a tarefa terminar (Ctrl+C para sair)')
    .option('--raw', 'mostra os arquivos de saída bruta registrados em runs/<id>/iter-NN/raw/')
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
        const arquivos = await arquivosBrutos(pastaTarefa(cfg.stateDir, id));
        if (arquivos.length === 0) process.stdout.write('sem saída bruta registrada para esta tarefa.\n');
        for (const a of arquivos) process.stdout.write(`== ${a.nome} ==\n${await readFile(a.caminho, 'utf8')}\n`);
        return;
      }

      const ac = new AbortController();
      process.once('SIGINT', () => ac.abort());
      await acompanharLogs({
        cfg,
        id,
        saida: (l) => process.stdout.write(l + '\n'),
        seguir: opts.follow === true,
        signal: ac.signal,
      });
    });
}
