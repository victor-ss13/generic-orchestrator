import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerLogs(program: Command): void {
  const cmd = program
    .command('logs')
    .description('Mostra os eventos e a saída de uma tarefa')
    .argument('<id>', 'id da tarefa')
    .option('--follow', 'acompanha em tempo real')
    .option('--raw', 'mostra a saída bruta das CLIs');
  stub(cmd, 'M5');
}
