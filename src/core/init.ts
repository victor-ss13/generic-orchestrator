import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildTemplate } from '../config/template.js';
import { CONFIG_FILE, loadDefaults, resolveConfig } from '../config/load.js';

/** O config já existe: erro de uso, não de configuração. */
export class ConfigJaExisteError extends Error {
  constructor(readonly path: string) {
    super(`${path} já existe; remova-o ou edite-o manualmente`);
    this.name = 'ConfigJaExisteError';
  }
}

/**
 * Cria `orchestra.config.json` de exemplo em `dir`. Nunca sobrescreve um arquivo existente.
 * Valida o modelo antes de gravar, para não criar um config que o próprio orchestra rejeita.
 */
export async function runInit(dir: string): Promise<{ path: string }> {
  const target = resolve(dir, CONFIG_FILE);
  const template = buildTemplate(dir);
  const defaults = await loadDefaults();
  resolveConfig(template, defaults, target); // lança ConfigError se o modelo estiver inválido

  const text = JSON.stringify(template, null, 2) + '\n';
  try {
    await writeFile(target, text, { encoding: 'utf8', flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new ConfigJaExisteError(target);
    throw e;
  }
  return { path: target };
}
