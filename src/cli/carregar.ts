import { loadConfig, type ResolvedConfig } from '../config/load.js';
import { ConfigError } from '../core/errors.js';

/** Carrega a config do workspace; em erro de config imprime a mensagem e devolve undefined (exit 1). */
export async function carregarConfig(workspace: string | undefined): Promise<ResolvedConfig | undefined> {
  try {
    return await loadConfig(workspace ?? process.cwd());
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`${e.message}\n`);
      process.exitCode = 1;
      return undefined;
    }
    throw e;
  }
}
