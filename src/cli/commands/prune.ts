import type { Command } from 'commander';
import { aplicarPrune, linhasPrune, planejarPrune } from '../../core/prune.js';
import { carregarConfig } from '../carregar.js';

/** Inteiro >= 0 a partir do texto da flag; `undefined` se a flag não foi dada; lança se inválido. */
export function lerDias(valor: string | undefined, flag: string): number | undefined {
  if (valor === undefined) return undefined;
  if (!/^\d+$/.test(valor.trim())) throw new Error(`${flag}: valor inválido "${valor}" (use um inteiro >= 0, em dias)`);
  return Number(valor);
}

export function registerPrune(program: Command): void {
  program
    .command('prune')
    .description('Limpa o estado do orquestrador: registros de dry-run e patches de segurança antigos (prévia por padrão)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--dry-run-days <n>', 'idade mínima (dias) dos registros de dry-run a apagar (padrão: retention.dryRunDays)')
    .option('--patch-days <n>', 'idade mínima (dias) dos patches de segurança a apagar (padrão: retention.safetyPatchDays)')
    .option('--apply', 'apaga de verdade (sem esta flag só mostra a prévia)')
    .action(async (opts: { workspace?: string; dryRunDays?: string; patchDays?: string; apply?: boolean }) => {
      let dryRunDias: number | undefined;
      let patchDias: number | undefined;
      try {
        dryRunDias = lerDias(opts.dryRunDays, '--dry-run-days');
        patchDias = lerDias(opts.patchDays, '--patch-days');
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exitCode = 1;
        return;
      }
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const plano = await planejarPrune(cfg, { ...(dryRunDias !== undefined ? { dryRunDias } : {}), ...(patchDias !== undefined ? { patchDias } : {}) });
      const resultado = opts.apply ? await aplicarPrune(cfg, plano.itens) : undefined;
      process.stdout.write(linhasPrune(plano, resultado).join('\n') + '\n');
      if (resultado && resultado.falhas.length > 0) process.exitCode = 2;
    });
}
