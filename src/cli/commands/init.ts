import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerInit(program: Command): void {
  const cmd = program
    .command('init')
    .description('Cria um orchestra.config.json de exemplo no workspace')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)');
  stub(cmd, 'M2');
}
