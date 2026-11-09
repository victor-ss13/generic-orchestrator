import type { Command } from 'commander';

/**
 * Marca um comando como ainda não implementado. Mantém a superfície do CLI
 * (`--help`) estável desde o M1; a implementação real entra no marco indicado.
 */
export function stub(cmd: Command, milestone: string): void {
  cmd.action(() => {
    process.stderr.write(`orchestra ${cmd.name()}: ainda não implementado (previsto no marco ${milestone}).\n`);
    process.exitCode = 1;
  });
}
