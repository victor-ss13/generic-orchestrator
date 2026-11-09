import { posix } from 'node:path';

/**
 * Hardening por run do Claude (01 §6, camada 2). Gera um JSON de `--settings` com regras `deny`
 * para cada caminho proibido (sufixo oposto e pastas sem sufixo não autorizadas).
 *
 * ESTADO (M6/M7): o `deny` bloqueia leitura quando o caminho está na forma `//c/caminho/**` (validado em um
 * caso). É defesa em profundidade: a barreira real é o scope guard.
 */

/**
 * Converte um caminho local para a forma de regra do Claude que FUNCIONOU no M6 (pendência 2):
 * `//c/caminho` (`//` = absoluto a partir da raiz; Windows: unidade minúscula, sem dois-pontos).
 * A forma `//C:/caminho` é aceita pela CLI mas NÃO bloqueia nada (silenciosamente ineficaz).
 *
 * Normaliza antes de converter: barras invertidas e duplicadas, `.`/`..`, barra final e caixa da unidade.
 * Caminho relativo é erro: uma regra relativa mudaria de significado conforme o cwd.
 */
export function caminhoParaRegra(caminho: string): string {
  const trocado = caminho.split('\\').join('/');
  const unidade = /^([A-Za-z]):(?:\/|$)/.exec(trocado);
  if (unidade) {
    const resto = posix.normalize('/' + trocado.slice(2)).replace(/\/+$/, '');
    return `//${unidade[1]!.toLowerCase()}${resto}`;
  }
  if (!trocado.startsWith('/')) {
    throw new Error(`caminho relativo não pode virar regra deny: "${caminho}" (use caminho absoluto)`);
  }
  // UNC (`//servidor/share`) e POSIX absoluto (`/home/x`): mantém a raiz `//` da regra.
  const norm = posix.normalize(trocado).replace(/\/+$/, '');
  return norm.startsWith('//') ? norm : `/${norm}`;
}

/** Regras `deny` de leitura, edição e escrita para cada caminho negado. */
export function regrasDeny(caminhos: string[]): string[] {
  const regras: string[] = [];
  for (const c of caminhos) {
    const alvo = caminhoParaRegra(c);
    regras.push(`Read(${alvo}/**)`, `Edit(${alvo}/**)`, `Write(${alvo}/**)`);
  }
  return [...new Set(regras)];
}

/** JSON de `--settings` (conteúdo do arquivo gerado por run). */
export function gerarSettingsHardening(caminhosNegados: string[]): string {
  return JSON.stringify({ permissions: { deny: regrasDeny(caminhosNegados) } }, null, 2) + '\n';
}

/** Ferramentas de escrita, negadas ao Reviewer e ao Planner (somente leitura). */
export const FERRAMENTAS_ESCRITA = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;

/**
 * Ferramentas negadas por papel (01 §6, camada 2). Reviewer e Planner são somente leitura.
 * Developer e Tester escrevem: o Tester só pode tocar arquivos de teste, o que o scope guard verifica
 * (a ferramenta não distingue arquivo de teste de produção).
 */
export function ferramentasNegadasDoPapel(papel: 'planner' | 'developer' | 'reviewer' | 'tester'): string[] {
  return papel === 'reviewer' || papel === 'planner' ? [...FERRAMENTAS_ESCRITA] : [];
}
