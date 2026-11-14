import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { versaoDoBinario } from '../../src/core/doctor.js';

// Defeito do README (validação ponta a ponta): no Windows, `doctor` com a CLI instalada como shim `.cmd` (npm) falhava
// com `spawn EINVAL`, embora as chamadas reais do pipeline funcionassem (elas passam por buildCommand).
const windows = process.platform === 'win32';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-shim-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('doctor: versão de binário', () => {
  it.skipIf(!windows)('executa um shim .cmd e devolve a primeira linha da saída', async () => {
    const shim = join(dir, 'cli-falsa.cmd');
    await writeFile(shim, '@echo off\r\necho 9.9.9 (CLI falsa)\r\necho segunda linha\r\n');
    expect(await versaoDoBinario(shim)).toBe('9.9.9 (CLI falsa)');
  });

  it('executa o próprio node como binário comum', async () => {
    expect(await versaoDoBinario(process.execPath)).toMatch(/^v\d+\./);
  });
});
