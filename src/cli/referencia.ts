import type { Command } from 'commander';

/** Todos os comandos do programa (inclusive subcomandos), em ordem de declaração, com o caminho completo ("queue add"). */
export function listarComandos(programa: Command): Array<{ caminho: string; comando: Command }> {
  const out: Array<{ caminho: string; comando: Command }> = [];
  const visitar = (c: Command, prefixo: string): void => {
    for (const sub of c.commands) {
      const caminho = prefixo ? `${prefixo} ${sub.name()}` : sub.name();
      out.push({ caminho, comando: sub });
      visitar(sub, caminho);
    }
  };
  visitar(programa, '');
  return out;
}

/** Flags longas (`--xxx`) declaradas por um comando. */
export function flagsDoComando(c: Command): string[] {
  return c.options.map((o) => o.long).filter((f): f is string => typeof f === 'string');
}

/**
 * Texto de referência da CLI: o `--help` real do programa e de cada comando, com largura fixa (80) para a saída ser
 * determinística. Gera `docs/08-referencia-cli.md` (scripts/gerar-referencia-cli.mjs); um teste confere que o arquivo
 * versionado bate com o CLI atual.
 */
export function gerarReferenciaCli(programa: Command): string {
  const ajuda = (c: Command): string => {
    c.configureHelp({ helpWidth: 80 });
    return c.helpInformation().replace(/\r\n/g, '\n').trimEnd();
  };
  const partes: string[] = [
    '# 08 — Referência da CLI (gerada)',
    '',
    '> Arquivo GERADO a partir do próprio CLI: não edite. Para atualizar: `npm run build && node scripts/gerar-referencia-cli.mjs`.',
    '> Um teste (`test/unit/readme-comandos.test.ts`) falha se este arquivo ficar diferente do `--help` real.',
    '',
    '## `orchestra --help`',
    '',
    '```text',
    ajuda(programa),
    '```',
  ];
  for (const { caminho, comando } of listarComandos(programa)) {
    partes.push('', `## \`orchestra ${caminho} --help\``, '', '```text', ajuda(comando), '```');
  }
  return partes.join('\n') + '\n';
}
