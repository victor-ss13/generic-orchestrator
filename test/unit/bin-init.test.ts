import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveBinary } from '../../src/providers/bin.js';
import { ConfigJaExisteError, runInit } from '../../src/core/init.js';
import { loadConfig } from '../../src/config/load.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-bin-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('resolveBinary', () => {
  it('encontra um caminho absoluto existente', async () => {
    const r = await resolveBinary(process.execPath);
    expect(r?.path).toBe(process.execPath);
    expect(r?.isCmdShim).toBe(false);
  });

  it('retorna null para binário inexistente', async () => {
    expect(await resolveBinary('nao-existe-orch-xyz', '')).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')('no Windows, acha um shim .cmd pelo PATH', async () => {
    await writeFile(join(dir, 'fakecli.cmd'), '@echo off\r\necho 1.0\r\n');
    const r = await resolveBinary('fakecli', dir);
    expect(r?.path).toBe(join(dir, 'fakecli.cmd'));
    expect(r?.isCmdShim).toBe(true);
  });
});

describe('runInit', () => {
  it('cria um config válido e não sobrescreve um existente', async () => {
    const { path } = await runInit(dir);
    expect(path).toBe(join(dir, 'orchestra.config.json'));
    const cfg = await loadConfig(dir);
    expect(cfg.repos.app).toBeDefined();

    const erro = await runInit(dir).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ConfigJaExisteError);
    expect((erro as Error).message).toContain('já existe');
  });
});
