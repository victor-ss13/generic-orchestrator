import type { Command } from 'commander';
import { stub } from '../stub.js';

// A sondagem do M0 roda por scripts/probe.mjs. A promoção para subcomando fica para o M3.
export function registerProbe(program: Command): void {
  const cmd = program.command('probe').description('Sondagem das CLIs (gera docs/probe-results/)');
  stub(cmd, 'M3');
}
