import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE_DIR = fileURLToPath(new URL('../fake-cli/', import.meta.url));

/**
 * Cria o launcher de uma CLI falsa dentro de `dir` e devolve o caminho a usar como `bin`.
 * No Windows gera um shim `.cmd` (o mesmo caso do claude.cmd/agy.cmd reais), então os testes
 * passam pelo caminho de cmd.exe. Em POSIX gera um script sh executável.
 */
export function criarFakeBin(dir: string, nome: 'claude' | 'agy'): string {
  const script = join(FAKE_DIR, `fake-${nome}.mjs`);
  if (process.platform === 'win32') {
    const alvo = join(dir, `fake-${nome}.cmd`);
    writeFileSync(alvo, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, 'utf8');
    return alvo;
  }
  const alvo = join(dir, `fake-${nome}`);
  writeFileSync(alvo, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, 'utf8');
  chmodSync(alvo, 0o755);
  return alvo;
}
