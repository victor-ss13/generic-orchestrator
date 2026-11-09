import { access, constants } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, join } from 'node:path';

export interface ResolvedBin {
  /** Caminho completo do executável encontrado. */
  path: string;
  /** Verdadeiro se for um shim .cmd/.bat. Esses precisam de cmd.exe (tratado no M3). */
  isCmdShim: boolean;
}

/**
 * Localiza um binário sem usar shell. No Windows tenta também .exe, .cmd e .bat,
 * porque `claude` e `agy` podem estar instalados como executável ou como shim.
 * Retorna null se não encontrar.
 */
export async function resolveBinary(bin: string, pathEnv = process.env.PATH ?? ''): Promise<ResolvedBin | null> {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const temExtensao = extname(bin) !== '';
  const caminhoExplicito = isAbsolute(bin) || bin.includes('/') || bin.includes('\\');
  const dirs = caminhoExplicito ? [''] : pathEnv.split(delimiter).filter((d) => d.length > 0);

  for (const dir of dirs) {
    for (const ext of temExtensao ? [''] : exts) {
      const alvo = dir ? join(dir, bin + ext) : bin + ext;
      try {
        await access(alvo, constants.F_OK);
        return { path: alvo, isCmdShim: /\.(cmd|bat)$/i.test(alvo) };
      } catch {
        // tenta o próximo candidato
      }
    }
  }
  return null;
}
