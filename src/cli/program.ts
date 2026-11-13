import { Command } from 'commander';
import { registerClassify } from './commands/classify.js';
import { registerDoctor } from './commands/doctor.js';
import { registerInit } from './commands/init.js';
import { registerLane } from './commands/lane.js';
import { registerLogs } from './commands/logs.js';
import { registerProbe } from './commands/probe.js';
import { registerPrune } from './commands/prune.js';
import { registerQueue } from './commands/queue.js';
import { registerResume } from './commands/resume.js';
import { registerRun } from './commands/run.js';
import { registerStatus } from './commands/status.js';

export const VERSION = '0.1.0';

/** Monta o programa `orchestra` com todos os comandos (stubs até os marcos correspondentes). */
export function createProgram(): Command {
  const program = new Command();
  program
    .name('orchestra')
    .description('Orquestrador determinístico de Claude Code e Antigravity (Fase 1)')
    .version(VERSION, '-v, --version', 'mostra a versão')
    .helpOption('-h, --help', 'mostra esta ajuda')
    .helpCommand('help [comando]', 'mostra a ajuda de um comando');

  registerInit(program);
  registerDoctor(program);
  registerProbe(program);
  registerClassify(program);
  registerRun(program);
  registerQueue(program);
  registerStatus(program);
  registerLogs(program);
  registerLane(program);
  registerResume(program);
  registerPrune(program);

  return program;
}
