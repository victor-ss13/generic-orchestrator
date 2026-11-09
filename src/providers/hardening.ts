/**
 * Hardening por run do Claude (01 §6, camada 2). Gera um JSON de `--settings` com regras `deny`
 * para cada caminho proibido (sufixo oposto e pastas sem sufixo não autorizadas).
 *
 * ESTADO: o efeito do `deny` ainda não está comprovado (pendência 2 do M0). O teste do M6 decide
 * se a camada é efetiva; o resultado fica registrado em docs/01 §6.
 */

/**
 * Converte um caminho local para a forma de regra do Claude. `//` = caminho absoluto a partir da raiz.
 * Windows: a documentação normaliza a unidade para minúscula sem dois pontos (`C:/x` → `//c/x`).
 * ESTADO: forma escolhida pela documentação (resumo, não texto literal). Validar com chamada real.
 */
export function caminhoParaRegra(caminho: string): string {
  const posix = caminho.replace(/\\/g, '/').replace(/\/+$/, '');
  const unidade = /^([A-Za-z]):\/(.*)$/.exec(posix);
  return unidade ? `//${unidade[1]!.toLowerCase()}/${unidade[2]}` : `//${posix}`;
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
