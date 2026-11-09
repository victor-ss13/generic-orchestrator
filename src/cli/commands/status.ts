import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerStatus(program: Command): void {
  const cmd = program
    .command('status')
    .description('Mostra pistas, fila e tarefas')
    .argument('[id]', 'id da tarefa (opcional)')
    .option('--json', 'saída em JSON');
  stub(cmd, 'M5');
}
