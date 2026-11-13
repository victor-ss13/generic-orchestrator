import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitReadonlyBuffer } from '../git/git.js';

/**
 * Política de fim de linha (EOL) — pendência 24.
 *
 * O Developer deve PRESERVAR o EOL do arquivo (CRLF continua CRLF, LF continua LF) nas linhas que adicionar. O
 * orquestrador não bloqueia: depois do Developer, para cada arquivo modificado ele compara o EOL das linhas ADICIONADAS
 * com o das linhas que o diff não tocou e avisa (`eol_mismatch`) quando diferem.
 *
 * Limites (documentados em docs/02):
 * - compara com as linhas NÃO alteradas do arquivo de trabalho, não com o blob do HEAD: com `core.autocrlf` o checkout do
 *   Windows converte o arquivo, e o blob do HEAD teria outro EOL sem que o agente tenha feito nada;
 * - só arquivos rastreados e modificados (arquivo novo não tem EOL de referência); binários são ignorados;
 * - arquivo que já tinha EOL misto nas linhas intactas não é avaliado; sem nenhuma linha intacta com EOL, idem;
 * - a última linha sem quebra de linha não conta.
 */

export type Eol = 'CRLF' | 'LF';

/** Resultado para um arquivo com EOL divergente. */
export interface EolDivergente {
  arquivo: string;
  /** EOL das linhas intactas do arquivo. */
  esperado: Eol;
  /** Linhas adicionadas com o OUTRO EOL. */
  divergentes: number;
  /** Total de linhas adicionadas com quebra de linha. */
  adicionadas: number;
}

/** Números (1-based, no arquivo novo) das linhas adicionadas, por arquivo, lidos de um `git diff` unificado. */
export function linhasAdicionadasDoPatch(patch: string): Map<string, Set<number>> {
  const porArquivo = new Map<string, Set<number>>();
  let arquivo: string | undefined;
  let novo = 0;
  let emHunk = false;
  for (const linha of patch.split('\n')) {
    if (linha.startsWith('diff --git ')) {
      arquivo = undefined;
      emHunk = false;
      continue;
    }
    if (!emHunk) {
      if (linha.startsWith('+++ ')) {
        const alvo = linha.slice(4).split('\t')[0]!.replace(/\r$/, '');
        // "/dev/null" = arquivo removido; nome entre aspas = caracteres especiais (não avaliado); senão "b/<caminho>"
        arquivo = alvo === '/dev/null' || alvo.startsWith('"') ? undefined : alvo.replace(/^b\//, '');
        continue;
      }
      if (linha.startsWith('@@')) {
        const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(linha);
        if (m && arquivo) {
          novo = Number(m[1]);
          emHunk = true;
          if (!porArquivo.has(arquivo)) porArquivo.set(arquivo, new Set());
        }
      }
      continue;
    }
    // dentro de um hunk
    if (linha.startsWith('@@')) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(linha);
      if (m) novo = Number(m[1]);
      continue;
    }
    if (linha.startsWith('\\')) continue; // "\ No newline at end of file"
    if (linha.startsWith('+')) {
      porArquivo.get(arquivo!)!.add(novo);
      novo++;
    } else if (linha.startsWith(' ')) {
      novo++;
    } else if (linha.startsWith('-')) {
      // removida: não avança o arquivo novo
    } else {
      emHunk = false; // linha fora do formato de hunk (próximo cabeçalho, linha vazia final)
    }
  }
  return porArquivo;
}

/** EOL de cada linha (1-based) de um conteúdo; `undefined` para a última linha sem quebra. */
function eolsDasLinhas(conteudo: Buffer): Array<Eol | undefined> {
  const eols: Array<Eol | undefined> = [];
  let inicio = 0;
  for (let i = 0; i < conteudo.length; i++) {
    if (conteudo[i] === 0x0a) {
      eols.push(i > inicio && conteudo[i - 1] === 0x0d ? 'CRLF' : 'LF');
      inicio = i + 1;
    }
  }
  if (inicio < conteudo.length) eols.push(undefined);
  return eols;
}

/** Compara o EOL das linhas adicionadas com o das linhas intactas. `undefined` = sem divergência ou sem como avaliar. */
export function eolDivergente(arquivo: string, conteudo: Buffer, adicionadas: ReadonlySet<number>): EolDivergente | undefined {
  if (conteudo.includes(0)) return undefined; // binário
  const eols = eolsDasLinhas(conteudo);
  const intactas = { CRLF: 0, LF: 0 };
  let nAdicionadas = 0;
  const adicionadasPorEol = { CRLF: 0, LF: 0 };
  eols.forEach((eol, i) => {
    if (!eol) return;
    if (adicionadas.has(i + 1)) {
      nAdicionadas++;
      adicionadasPorEol[eol]++;
    } else {
      intactas[eol]++;
    }
  });
  if (nAdicionadas === 0) return undefined;
  if (intactas.CRLF > 0 && intactas.LF > 0) return undefined; // já era misto: sem referência
  if (intactas.CRLF === 0 && intactas.LF === 0) return undefined; // nenhuma linha intacta com EOL
  const esperado: Eol = intactas.CRLF > 0 ? 'CRLF' : 'LF';
  const outro: Eol = esperado === 'CRLF' ? 'LF' : 'CRLF';
  const divergentes = adicionadasPorEol[outro];
  return divergentes > 0 ? { arquivo, esperado, divergentes, adicionadas: nAdicionadas } : undefined;
}

/** Arquivos modificados de uma worktree cujas linhas adicionadas usam EOL diferente do arquivo (somente leitura). */
export async function verificarEolDaWorktree(dir: string): Promise<EolDivergente[]> {
  const patch = (await gitReadonlyBuffer(dir, ['diff', '--binary', 'HEAD'])).toString('utf8');
  const out: EolDivergente[] = [];
  for (const [arquivo, linhas] of linhasAdicionadasDoPatch(patch)) {
    if (linhas.size === 0) continue;
    let conteudo: Buffer;
    try {
      conteudo = await readFile(join(dir, ...arquivo.split('/')));
    } catch {
      continue; // sumiu entre o diff e a leitura
    }
    const d = eolDivergente(arquivo, conteudo, linhas);
    if (d) out.push(d);
  }
  return out.sort((a, b) => a.arquivo.localeCompare(b.arquivo));
}
