import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ARQUIVOS_LENTOS } from '../../vitest.shared.js';

/** Pendência 11: a separação rápido/lento não pode ficar defasada (renomear um lento não pode derrubá-lo para o `npm test`). */
const raiz = fileURLToPath(new URL('../..', import.meta.url));

function arquivosDeTeste(pasta: string): string[] {
  return readdirSync(join(raiz, pasta), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.test.ts'))
    .map((d) => `${pasta}/${d.name}`);
}

describe('separação de testes rápidos e lentos', () => {
  it('todo item da lista de lentos existe (renomear ou apagar sem atualizar a lista falha aqui)', () => {
    for (const f of ARQUIVOS_LENTOS) expect(existsSync(join(raiz, f)), f).toBe(true);
  });

  it('a lista de lentos não tem duplicatas e só tem testes de integração', () => {
    expect(new Set(ARQUIVOS_LENTOS).size).toBe(ARQUIVOS_LENTOS.length);
    for (const f of ARQUIVOS_LENTOS) expect(f.startsWith('test/integration/'), f).toBe(true);
  });

  it('rápidos + lentos = todos os arquivos de teste (nenhum fica de fora)', () => {
    const todos = [...arquivosDeTeste('test/unit'), ...arquivosDeTeste('test/integration')].sort();
    const lentos = new Set<string>(ARQUIVOS_LENTOS);
    const rapidos = todos.filter((f) => !lentos.has(f));
    expect([...rapidos, ...ARQUIVOS_LENTOS].sort()).toEqual(todos);
    expect(rapidos.length).toBeGreaterThan(0);
  });
});
