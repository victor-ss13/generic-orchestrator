import { isAbsolute, relative, resolve } from 'node:path';

const IS_WIN = process.platform === 'win32';

// No Windows o sistema de arquivos é case-insensitive: compara em minúsculas.
const norm = (p: string): string => (IS_WIN ? p.toLowerCase() : p);

/** Verdadeiro se `child` está dentro de `parent` (ou é o próprio `parent`). */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(norm(resolve(parent)), norm(resolve(child)));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Verdadeiro se os dois caminhos apontam para o mesmo lugar. */
export function samePath(a: string, b: string): boolean {
  return norm(resolve(a)) === norm(resolve(b));
}

/** Segmentos de um caminho, aceitando `/` e `\`. */
export function segments(p: string): string[] {
  return p.split(/[\\/]+/).filter((s) => s.length > 0);
}
