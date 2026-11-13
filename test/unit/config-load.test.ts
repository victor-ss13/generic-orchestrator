import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { loadConfig } from '../../src/config/load.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-cfg-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadConfig (leitura de disco)', () => {
  it('carrega orchestra.config.json válido', async () => {
    await writeFile(join(dir, 'orchestra.config.json'), JSON.stringify(baseWorkspace(raizFicticia())));
    const cfg = await loadConfig(dir);
    expect(cfg.name).toBe('teste');
  });

  it('aceita BOM UTF-8 no arquivo (comum em editores do Windows)', async () => {
    const texto = String.fromCharCode(0xfeff) + JSON.stringify(baseWorkspace(raizFicticia()));
    await writeFile(join(dir, 'orchestra.config.json'), texto, 'utf8');
    await expect(loadConfig(dir)).resolves.toBeDefined();
  });

  it('arquivo ausente dá erro com instrução de init', async () => {
    const err = await loadConfig(dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).message).toContain('orchestra init');
  });

  it('JSON inválido dá erro de JSON', async () => {
    await writeFile(join(dir, 'orchestra.config.json'), '{ isto não é json');
    const err = await loadConfig(dir).catch((e: unknown) => e);
    expect((err as ConfigError).message).toContain('JSON inválido');
  });

  it('o exemplo do monorepo .NET + Angular é válido pelas mesmas regras (sem tocar nos repositórios)', async () => {
    const exemplo = fileURLToPath(new URL('../../examples/monorepo-dotnet-angular', import.meta.url));
    const cfg = await loadConfig(exemplo);
    expect(Object.keys(cfg.repos).sort()).toEqual(['backend', 'front', 'paciente', 'worker']);
    expect(cfg.schemaRepos).toEqual(['backend']);
  });
});
