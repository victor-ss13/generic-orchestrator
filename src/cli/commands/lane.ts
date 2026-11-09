import type { Command } from 'commander';
import { PROVIDERS, type ProviderId } from '../../config/schema.js';
import { liberarPista } from '../../core/lanes.js';
import { linhasLaneStatus } from '../../core/visao.js';
import { carregarConfig } from '../carregar.js';

function validarPista(nome: string): ProviderId | undefined {
  return (PROVIDERS as readonly string[]).includes(nome) ? (nome as ProviderId) : undefined;
}

export function registerLane(program: Command): void {
  const lane = program.command('lane').description('Estado e liberação das pistas');

  lane
    .command('status')
    .description('Mostra o estado das pistas e a situação das worktrees (somente leitura)')
    .argument('[pista]', 'claude ou antigravity (padrão: as duas)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (pista: string | undefined, opts: { workspace?: string }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const alvos = pista ? [validarPista(pista)] : [...PROVIDERS];
      if (alvos.some((a) => a === undefined)) {
        process.stderr.write(`pista inválida: use claude ou antigravity.\n`);
        process.exitCode = 1;
        return;
      }
      for (const a of alvos as ProviderId[]) {
        process.stdout.write((await linhasLaneStatus(cfg, a)).join('\n') + '\n');
      }
    });

  lane
    .command('release')
    .description('Libera a pista no lanes.json. Não altera a worktree.')
    .argument('<pista>', 'claude ou antigravity')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (pista: string, opts: { workspace?: string }) => {
      const alvo = validarPista(pista);
      if (!alvo) {
        process.stderr.write(`pista inválida: use claude ou antigravity.\n`);
        process.exitCode = 1;
        return;
      }
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      try {
        await liberarPista(cfg, alvo);
        process.stdout.write(
          `pista ${alvo} liberada no lanes.json. As worktrees não foram alteradas: revise as alterações antes de reutilizá-las.\n`,
        );
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exitCode = 1;
      }
    });
}
