import { posix } from 'node:path';

/**
 * Hardening por run do Claude (01 §6, camada 2). Gera um JSON de `--settings` com regras `deny`
 * para cada caminho proibido (sufixo oposto e pastas sem sufixo não autorizadas) e uma allow-list de Bash
 * por papel, com o caminho de cada worktree fixado na regra.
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

/** Papéis do pipeline. */
export type PapelClaude = 'planner' | 'developer' | 'reviewer' | 'tester';

/**
 * Nome exato da ferramenta de shell do Windows na Claude Code (visto em `permission_denials` e na ajuda da CLI).
 * Fica negada a TODOS os papéis: só a ferramenta Bash, com a allow-list abaixo, executa comandos.
 */
export const FERRAMENTA_POWERSHELL = 'PowerShell';

/** Subcomandos de git permitidos (somente leitura) e de dotnet (build e test). */
const GIT_LEITURA = ['status', 'diff', 'log'] as const;
const DOTNET_PERMITIDO = ['build', 'test'] as const;

/**
 * Padrões que NUNCA podem aparecer na allow-list, avaliados sobre o "esqueleto" da regra (sem o caminho):
 * `dotnet ef`, escrita do git, download e remoção de arquivos, git genérico (sem caminho fixo) e
 * encadeamento/redirecionamento de comandos.
 */
const BASH_PROIBIDO: readonly RegExp[] = [
  /\bdotnet\s+ef\b/i,
  /\bgit\b(?:\s+-C\s+\S+)?\s+(add|commit|push|reset|clean|restore|checkout|stash|rm|mv|rebase|merge|cherry-pick|revert|switch|tag|branch|apply|am|pull|fetch|worktree|config|init|clone)\b/i,
  /\b(curl|wget|rm|del|rmdir|rd|erase|remove-item|invoke-webrequest|iwr)\b/i,
  /\bgit\s+-C\s*(?::\*|\*|$)/i, // git -C genérico (sem caminho fixo)
  /^git\s*(?::\*|\s\*)?$/i, // git genérico
  /[;&|<>`$]/, // encadeamento, redirecionamento e substituição de comandos
];

const ARGUMENTO = '("[^"]*"|\\S+)';

/** Esqueleto da regra: o caminho concreto (de `-C` e da solution) vira "P", para checar só o comando. */
function esqueleto(inner: string): string {
  return inner
    .replace(new RegExp('(\\bgit\\s+-C\\s+)' + ARGUMENTO, 'i'), '$1P')
    .replace(new RegExp('(\\bdotnet\\s+(?:build|test)\\s+)' + ARGUMENTO, 'i'), '$1P');
}

/**
 * Valida a allow-list (lista branca estrita): só `Bash(git [-C <caminho>] status|diff|log ...)` e
 * `Bash(dotnet build|test <solution> ...)`. Lança erro, com a palavra "proibida", se qualquer regra fugir
 * disso ou contiver um padrão de `BASH_PROIBIDO` (dotnet ef, escrita do git, curl/wget, rm/del, git -C genérico).
 */
export function validarAllowBash(regras: readonly string[]): void {
  for (const r of regras) {
    const recusar = (motivo: string): never => {
      throw new Error(`regra de allow proibida: "${r}" (${motivo})`);
    };
    const m = /^Bash\((.*)\)$/s.exec(r);
    if (!m) return recusar('fora do formato Bash(...)');
    const inner = m[1]!;
    if (BASH_PROIBIDO.some((p) => p.test(esqueleto(inner)))) return recusar('comando proibido');
    // `git diff`/`git log` aceitam `--output=<arquivo>` (grava em disco; pendência 25). Nenhuma regra de allow pode citar
    // `--out…` e diff/log só podem ser liberados em FORMA EXATA (sem curinga `:*`), para que nada seja acrescentado ao comando.
    if (/--out/i.test(inner)) return recusar('opção --output grava arquivo');
    const git = /^git(?:\s+-C\s+("[^"]*"|\S+))?\s+([a-z-]+)/i.exec(inner);
    const dotnet = /^dotnet\s+([a-z-]+)\s+("[^"]*"|\S+)/i.exec(inner);
    if (git) {
      if (!(GIT_LEITURA as readonly string[]).includes(git[2]!.toLowerCase())) recusar('git só de leitura: status, diff ou log');
      if (['diff', 'log'].includes(git[2]!.toLowerCase()) && /:\*$/.test(inner)) recusar('git diff/log só em forma exata, sem curinga (a opção --output grava arquivo)');
    } else if (dotnet) {
      if (!(DOTNET_PERMITIDO as readonly string[]).includes(dotnet[1]!.toLowerCase())) recusar('dotnet só build ou test');
    } else {
      recusar('só git de leitura ou dotnet build/test com solution');
    }
  }
}

/** Contexto de uma chamada: worktrees da tarefa na pista e solutions .NET (caminhos absolutos). */
export interface ContextoComandos {
  worktrees: string[];
  solucoes: string[];
}

/** Regras de allow (para o `--settings`) e as formas exatas de comando (para o handoff), geradas juntas. */
export interface ComandosDoPapel {
  regras: string[];
  formas: string[];
  /** Regras `deny` de Bash (ex.: `git diff --output…`), além das de caminho. */
  negar: string[];
}

/** Variações de `git diff` liberadas em forma EXATA (nenhum argumento pode ser acrescentado, nem `--output`). */
export const DIFF_EXATOS = ['', '--stat', '--shortstat', '--name-only', '--name-status', '--check', '--stat HEAD', '--name-only HEAD'] as const;
/** Variações de `git log` liberadas em forma EXATA. */
export const LOG_EXATOS = ['--oneline', '--oneline -1', '--oneline -3', '--oneline -5', '--oneline -10', '--oneline -20'] as const;

/** Caminho no formato de comando: barras normais e, se tiver espaço, entre aspas duplas. Recusa metacaracteres de shell. */
export function caminhoParaComando(caminho: string): string {
  const c = caminho.split('\\').join('/');
  if (/["'`$&|;<>()*?!%^]/.test(c)) throw new Error(`caminho com caractere não suportado na allow-list: "${caminho}"`);
  return /\s/.test(c) ? `"${c}"` : c;
}

/**
 * Comandos Bash permitidos por papel, com o caminho de cada worktree (e solution) FIXADO na regra:
 * todos os papéis: `git -C <worktree> status|diff|log` (somente leitura); developer e tester, além disso,
 * `dotnet build|test <solution absoluta>`. Nunca um `git -C` genérico. Os `deny` continuam prevalecendo.
 */
export function comandosDoPapel(papel: PapelClaude, ctx: ContextoComandos): ComandosDoPapel {
  const regras: string[] = [];
  const formas: string[] = [];
  const negar: string[] = [];
  for (const w of ctx.worktrees) {
    const c = caminhoParaComando(w);
    // status: por prefixo (não há opção que grave arquivo); diff e log: só as formas exatas; `--output` negado por garantia.
    regras.push(`Bash(git -C ${c} status:*)`);
    for (const d of DIFF_EXATOS) regras.push(`Bash(git -C ${c} diff${d ? ' ' + d : ''})`);
    for (const l of LOG_EXATOS) regras.push(`Bash(git -C ${c} log ${l})`);
    negar.push(`Bash(git -C ${c} diff --output:*)`, `Bash(git -C ${c} log --output:*)`);
    formas.push(`git -C ${c} status --porcelain`, `git -C ${c} diff --stat`, `git -C ${c} log --oneline -5`);
  }
  if (papel === 'developer' || papel === 'tester') {
    for (const s of ctx.solucoes) {
      const c = caminhoParaComando(s);
      regras.push(`Bash(dotnet build ${c}:*)`, `Bash(dotnet test ${c}:*)`);
      formas.push(`dotnet build ${c} --no-restore`, `dotnet test ${c} --no-restore`);
    }
  }
  validarAllowBash(regras);
  return { regras, formas, negar };
}

/**
 * Avaliação APROXIMADA de um comando Bash contra as regras (semântica da CLI, assumida): `deny` vence `allow`; regra
 * `Bash(prefixo:*)` casa o comando igual ao prefixo ou começando por "prefixo "; regra sem `:*` casa só o comando exato.
 * Serve aos testes de negação (a CLI real é a autoridade; o scope guard detecta o efeito em disco).
 */
export function avaliarComandoBash(allow: readonly string[], deny: readonly string[], comando: string): 'permitido' | 'negado' {
  const casa = (regra: string): boolean => {
    const m = /^Bash\((.*)\)$/s.exec(regra);
    if (!m) return false;
    const corpo = m[1]!;
    if (corpo.endsWith(':*')) {
      const prefixo = corpo.slice(0, -2);
      return comando === prefixo || comando.startsWith(prefixo + ' ');
    }
    return comando === corpo;
  };
  if (deny.some(casa)) return 'negado';
  return allow.some(casa) ? 'permitido' : 'negado';
}

/** JSON de `--settings` (conteúdo do arquivo gerado por run): `allow` de Bash do papel + `deny` de caminhos. */
export function gerarSettingsHardening(caminhosNegados: string[], permitirComandos: string[] = [], negarComandos: string[] = []): string {
  validarAllowBash(permitirComandos);
  const deny = [...regrasDeny(caminhosNegados), ...new Set(negarComandos)];
  const permissions = permitirComandos.length > 0 ? { allow: [...new Set(permitirComandos)], deny } : { deny };
  return JSON.stringify({ permissions }, null, 2) + '\n';
}

/** Ferramentas de escrita, negadas ao Reviewer e ao Planner (somente leitura). */
export const FERRAMENTAS_ESCRITA = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;

/**
 * Ferramentas negadas por papel (01 §6, camada 2). Todos os papéis: `PowerShell` (só a ferramenta Bash executa
 * comandos). Reviewer e Planner, além disso, não têm ferramentas de escrita. Developer e Tester escrevem: o Tester
 * só pode tocar arquivos de teste, o que o scope guard verifica (a ferramenta não distingue teste de produção).
 */
export function ferramentasNegadasDoPapel(papel: PapelClaude): string[] {
  return papel === 'reviewer' || papel === 'planner' ? [...FERRAMENTAS_ESCRITA, FERRAMENTA_POWERSHELL] : [FERRAMENTA_POWERSHELL];
}
