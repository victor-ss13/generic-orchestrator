import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerClassify(program: Command): void {
  const cmd = program
    .command('classify')
    .description('Apenas classifica uma tarefa e imprime o JSON')
    .argument('<descricao>', 'descrição da tarefa');
  stub(cmd, 'M4');
}
