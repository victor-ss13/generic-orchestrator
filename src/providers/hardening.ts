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

/**
 * Comandos Bash que NUNCA podem entrar na allow-list (nem por engano numa edição futura):
 * `dotnet ef`, qualquer escrita do git, download e remoção de arquivos. Os `deny` continuam prevalecendo,
 * mas esta trava impede que a regra proibida chegue a ser gerada.
 */
const BASH_PROIBIDO = [
  /\bdotnet\s+ef\b/i,
  /\bgit\s+(add|commit|push|reset|clean|restore|checkout|stash|rm|mv|rebase|merge|cherry-pick|revert|switch|tag|branch|apply|am|pull|fetch|worktree)\b/i,
  /\b(curl|wget|rm|del|rmdir|rd|erase|remove-item|invoke-webrequest|iwr)\b/i,
];

/** Lança erro se uma regra da allow-list contiver comando proibido (ver `BASH_PROIBIDO`). */
export function validarAllowBash(regras: readonly string[]): void {
  for (const r of regras) {
    if (BASH_PROIBIDO.some((p) => p.test(r))) throw new Error(`regra de allow proibida: "${r}"`);
  }
}

/** Leitura do git, permitida a todos os papéis (nunca escrita). */
const GIT_LEITURA = ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)'] as const;

/**
 * Allow-list de Bash por papel (`permissions.allow`). Com `--permission-prompts none`, o que não está
 * permitido é negado em vez de perguntado, então Developer e Tester precisam poder compilar/testar.
 * Planner e Reviewer só leem o git. Os `deny` de caminho continuam valendo por cima.
 */
export function bashPermitidoDoPapel(papel: 'planner' | 'developer' | 'reviewer' | 'tester'): string[] {
  const regras =
    papel === 'developer' || papel === 'tester'
      ? ['Bash(dotnet build:*)', 'Bash(dotnet test:*)', ...GIT_LEITURA]
      : [...GIT_LEITURA];
  validarAllowBash(regras);
  return regras;
}

/** JSON de `--settings` (conteúdo do arquivo gerado por run): `allow` de Bash do papel + `deny` de caminhos. */
export function gerarSettingsHardening(caminhosNegados: string[], permitirComandos: string[] = []): string {
  validarAllowBash(permitirComandos);
  const permissions: { allow?: string[]; deny: string[] } = { deny: regrasDeny(caminhosNegados) };
  if (permitirComandos.length > 0) permissions.allow = [...new Set(permitirComandos)];
  // `allow` primeiro, só para a leitura humana do arquivo.
  return JSON.stringify({ permissions: permissions.allow ? { allow: permissions.allow, deny: permissions.deny } : permissions }, null, 2) + '\n';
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
