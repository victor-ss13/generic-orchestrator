import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerDoctor(program: Command): void {
  const cmd = program
    .command('doctor')
    .description('Verifica config, binários, worktrees e pistas')
    .option('--list-models', 'lista os modelos disponíveis nas CLIs');
  stub(cmd, 'M2');
}
