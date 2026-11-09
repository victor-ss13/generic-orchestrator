import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerRun(program: Command): void {
  const cmd = program
    .command('run')
    .description('Classifica, roteia e executa o pipeline de uma tarefa')
    .argument('<descricao>', 'descrição da tarefa')
    .option('--tier <n>', 'força o tier (1–6)')
    .option('--authorize <repos>', 'repos compartilhados liberados nesta tarefa, separados por vírgula')
    .option('--repos <repos>', 'repos lógicos envolvidos, separados por vírgula')
    .option('--dry-run', 'classifica e roteia sem executar')
    .option('--wait', 'espera a pista ficar livre');
  stub(cmd, 'M7');
}
