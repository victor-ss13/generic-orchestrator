import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerLane(program: Command): void {
  const lane = program.command('lane').description('Estado e liberação das pistas');
  const lanes = '<claude|antigravity>';
  stub(lane.command('status').description('mostra o estado das pistas'), 'M5');
  stub(lane.command('release').description('libera uma pista manualmente').argument(lanes, 'pista'), 'M5');
}
