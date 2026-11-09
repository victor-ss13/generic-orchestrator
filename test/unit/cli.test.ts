import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';

const COMANDOS = [
  'init',
  'doctor',
  'probe',
  'classify',
  'run',
  'queue',
  'status',
  'logs',
  'lane',
  'resume',
];

describe('CLI orchestra (M1: stubs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('--help lista todos os comandos previstos', () => {
    const ajuda = createProgram().helpInformation();
    for (const nome of COMANDOS) {
      expect(ajuda).toMatch(new RegExp(`^\\s+${nome}\\b`, 'm'));
    }
  });

  it('subcomandos de queue e lane existem', () => {
    const program = createProgram();
    const queue = program.commands.find((c) => c.name() === 'queue');
    const lane = program.commands.find((c) => c.name() === 'lane');
    expect(queue?.commands.map((c) => c.name()).sort()).toEqual(['add', 'cancel', 'list', 'start', 'stop']);
    expect(lane?.commands.map((c) => c.name()).sort()).toEqual(['release', 'status']);
  });

  it('comando ainda stub (run, M7) informa o marco e sai com código 1', async () => {
    const escrita = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const program = createProgram().exitOverride();
    await program.parseAsync(['node', 'orchestra', 'run', 'qualquer tarefa']);
    expect(escrita).toHaveBeenCalledWith(expect.stringContaining('previsto no marco M7'));
    expect(process.exitCode).toBe(1);
  });
});
