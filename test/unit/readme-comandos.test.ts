import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { flagsDoComando, gerarReferenciaCli, listarComandos } from '../../src/cli/referencia.js';

/**
 * A documentação de uso só pode citar comandos e flags que existem no CLI real. Este teste lê os blocos de código do README e do
 * guia (linhas que começam com `orchestra`) e a tabela de flags do README, e falha se algum comando ou flag deixou de existir.
 * Também confere que docs/08-referencia-cli.md (gerado) bate com o `--help` atual.
 */
const raiz = new URL('../../', import.meta.url);
const ler = (rel: string): string => readFileSync(new URL(rel, raiz), 'utf8').replace(/\r\n/g, '\n');

/** Linhas `orchestra ...` dentro de blocos ``` (sem o comentário final `# ...`). */
function comandosDosBlocos(md: string): string[] {
  const out: string[] = [];
  let dentro = false;
  for (const linha of md.split('\n')) {
    if (linha.startsWith('```')) {
      dentro = !dentro;
      continue;
    }
    if (dentro && /^orchestra(\s|$)/.test(linha)) out.push(linha.replace(/\s+#\s.*$/, '').trim());
  }
  return out;
}

function tokens(linha: string): string[] {
  return linha.match(/"[^"]*"|\S+/g) ?? [];
}

/** Resolve o caminho do comando (`queue add`) e devolve o comando e os tokens restantes. */
function resolver(programa: Command, toks: string[]): { comando: Command; caminho: string; resto: string[] } {
  let atual = programa;
  const caminho: string[] = [];
  let i = 1; // toks[0] === 'orchestra'
  while (i < toks.length) {
    const t = toks[i]!;
    const sub = atual.commands.find((c) => c.name() === t);
    if (t.startsWith('-') || t.startsWith('"') || !sub) break;
    atual = sub;
    caminho.push(t);
    i++;
  }
  return { comando: atual, caminho: caminho.join(' '), resto: toks.slice(i) };
}

describe('documentação × CLI real', () => {
  const programa = createProgram();
  const docs = { 'README.md': ler('README.md'), 'docs/06-guia-de-uso.md': ler('docs/06-guia-de-uso.md') };

  for (const [nome, md] of Object.entries(docs)) {
    it(`${nome}: todo comando e flag citados em blocos de código existem`, () => {
      const linhas = comandosDosBlocos(md);
      expect(linhas.length).toBeGreaterThan(8); // não pode passar vazio
      const erros: string[] = [];
      for (const linha of linhas) {
        const { comando, caminho, resto } = resolver(programa, tokens(linha));
        const primeiro = tokens(linha)[1] ?? '';
        if (!caminho && !primeiro.startsWith('-')) erros.push(`${linha}: comando desconhecido "${primeiro}"`);
        const aceitas = new Set([...flagsDoComando(comando), '--help']);
        for (const t of resto) {
          if (t.startsWith('--') && !aceitas.has(t)) erros.push(`${linha}: flag ${t} não existe em "orchestra ${caminho}"`);
        }
      }
      expect(erros).toEqual([]);
    });
  }

  it('README.md: as flags da tabela de flags existem em `run` ou em `queue add`', () => {
    const flagsRun = new Set(flagsDoComando(listarComandos(programa).find((c) => c.caminho === 'run')!.comando));
    const flagsQueue = new Set(flagsDoComando(listarComandos(programa).find((c) => c.caminho === 'queue add')!.comando));
    const citadas = [...docs['README.md'].matchAll(/^\| `(--[a-z-]+)/gm)].map((m) => m[1]!);
    expect(citadas.length).toBeGreaterThanOrEqual(10);
    for (const f of citadas) expect(flagsRun.has(f) || flagsQueue.has(f), `flag ${f}`).toBe(true);
  });

  it('README.md: os comandos da tabela de comandos existem', () => {
    const nomes = new Set(listarComandos(programa).map((c) => c.caminho.split(' ')[0]));
    const citados = [...docs['README.md'].matchAll(/^\| `orchestra ([a-z]+)/gm)].map((m) => m[1]!);
    expect(citados.length).toBeGreaterThanOrEqual(10);
    for (const c of citados) expect(nomes.has(c), `comando ${c}`).toBe(true);
  });

  it('docs/08-referencia-cli.md bate com o --help atual (regenere: npm run build && node scripts/gerar-referencia-cli.mjs)', () => {
    expect(ler('docs/08-referencia-cli.md')).toBe(gerarReferenciaCli(createProgram()).replace(/\r\n/g, '\n'));
  });
});
