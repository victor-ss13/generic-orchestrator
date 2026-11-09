import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerResume(program: Command): void {
  const cmd = program
    .command('resume')
    .description('Reexecuta uma tarefa a partir do estágio salvo')
    .argument('<id>', 'id da tarefa');
  stub(cmd, 'M7');
}
