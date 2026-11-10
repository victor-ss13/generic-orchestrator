import type { ProviderId } from '../config/schema.js';
import { criteriosEmAberto, linhasForaDeCodigo, parseFindings } from './parsers.js';

/** Valor por ferramenta/pista (as chaves são as mesmas: `claude` e `antigravity`). */
export type PorFerramenta = { claude?: number | undefined; antigravity?: number | undefined };

/** Limites de um run, vindos das flags da CLI (valem junto com os da config; vale o mais restritivo). */
export interface LimitesRun {
  maxCalls?: PorFerramenta;
  maxTier?: PorFerramenta;
}

const FERRAMENTAS: readonly ProviderId[] = ['claude', 'antigravity'];

/**
 * Lê "8" (vale para as duas ferramentas) ou "claude=8,antigravity=4". Devolve `undefined` se vazio.
 * Lança Error com mensagem em português se o texto for inválido.
 */
export function parseLimitePorFerramenta(texto: string, nome: string, min: number, max: number): PorFerramenta {
  const t = texto.trim();
  const fora = (v: string): never => {
    throw new Error(`${nome}: valor inválido "${v}" (esperado um inteiro de ${min} a ${max})`);
  };
  const inteiro = (v: string): number => {
    if (!/^\d+$/.test(v)) return fora(v);
    const n = Number(v);
    return n >= min && n <= max ? n : fora(v);
  };
  if (t === '') throw new Error(`${nome}: valor vazio`);
  if (/^\d+$/.test(t)) {
    const n = inteiro(t);
    return { claude: n, antigravity: n };
  }
  const saida: PorFerramenta = {};
  for (const par of t.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]+)=(.+)$/.exec(par);
    if (!m || !FERRAMENTAS.includes(m[1] as ProviderId)) {
      throw new Error(`${nome}: item inválido "${par}" (use um número ou claude=N,antigravity=N)`);
    }
    saida[m[1] as ProviderId] = inteiro(m[2]!.trim());
  }
  return saida;
}

/** O mais restritivo entre dois tetos (indefinido = sem teto). */
export function menorTeto(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

export function tetoDeTier(cfgPorPista: PorFerramenta | undefined, run: LimitesRun | undefined, lane: ProviderId): number | undefined {
  return menorTeto(cfgPorPista?.[lane], run?.maxTier?.[lane]);
}

export function tetoDeChamadas(cfgPorFerramenta: PorFerramenta | undefined, run: LimitesRun | undefined, ferramenta: ProviderId): number | undefined {
  return menorTeto(cfgPorFerramenta?.[ferramenta], run?.maxCalls?.[ferramenta]);
}

// ------------------------------------------------------------------ "mesmo motivo de falha" (A-1)

/**
 * Como o "mesmo motivo" é calculado (determinístico, sem modelo):
 *
 * 1. Do relatório que reprovou extrai os ITENS REPROVADOS:
 *    - Tester: cada critério de aceite em aberto (`[ ]`) e cada item da seção "Falhas:" do TEST REPORT;
 *    - Reviewer: cada finding BLOCKER/MAJOR/MINOR (`[Fn][SEV] título`) — a severidade entra, o id não.
 * 2. De cada item toma só o TÍTULO (texto até o primeiro `:`, ` — `, ` - `, `.`, `(` ou `;`), tira acentos, caixa,
 *    aspas/crases/pontuação e palavras vazias (artigos, preposições, "nao", "verificado"...), e fica com o CONJUNTO de
 *    palavras de 3+ letras. Ex.: `Critério "BOM UTF-8 sem BOM" não verificável…` e `UTF-8 sem BOM: não verificado…`
 *    viram, os dois, {bom, utf}.
 * 3. Dois itens são "o mesmo" se o coeficiente de sobreposição |A∩B| / min(|A|,|B|) for >= 0,6.
 * 4. Duas falhas têm o MESMO MOTIVO se os dois conjuntos de itens são não vazios e cada item de um casa com algum
 *    item do outro (simétrico). Sem itens extraíveis, nunca é "o mesmo" (não dá para afirmar).
 */
export type AssinaturaFalha = string[][];

const PALAVRAS_VAZIAS = new Set([
  'para', 'com', 'sem', 'que', 'nao', 'nos', 'nas', 'dos', 'das', 'por', 'uma', 'uns', 'umas', 'ser', 'esta', 'este',
  'como', 'mais', 'ainda', 'entre', 'sobre', 'todo', 'toda', 'todos', 'todas', 'apenas', 'mesmo', 'deve', 'devem',
  'verificado', 'verificada', 'verificavel', 'verificaveis', 'verificar', 'liberadas', 'liberados', 'liberada', 'liberado',
  'ferramentas', 'comandos', 'criterio', 'criterios', 'item', 'itens', 'falha', 'falhas', 'bloqueio', 'ambiente',
]);

const LIMIAR_SOBREPOSICAO = 0.6;

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Título do item: texto até o primeiro separador forte. */
function tituloDoItem(item: string): string {
  const limpo = item.replace(/^(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?/, '').trim();
  const corte = limpo.search(/:| — | - |\. |\.$|\(|;/);
  return corte > 0 ? limpo.slice(0, corte) : limpo;
}

export function palavrasDoTitulo(item: string): string[] {
  const texto = semAcento(tituloDoItem(item)).toLowerCase().replace(/[`"'“”‘’*_]/g, ' ').replace(/[^a-z0-9]+/g, ' ');
  const palavras = texto.split(' ').filter((p) => p.length >= 3 && !PALAVRAS_VAZIAS.has(p) && !/^\d+$/.test(p));
  return [...new Set(palavras)].sort();
}

/** Itens da seção "Falhas:" de um TEST REPORT (bullets até a próxima seção de mesmo nível). */
export function itensDeFalhas(relatorio: string): string[] {
  const linhas = linhasForaDeCodigo(relatorio);
  const itens: string[] = [];
  let dentro = false;
  for (const bruta of linhas) {
    const linha = bruta.replace(/\s+$/, '');
    if (/^-?\s*Falhas?\s*:/i.test(linha.trim())) {
      dentro = true;
      const resto = linha.trim().replace(/^-?\s*Falhas?\s*:\s*/i, '');
      if (resto && !/^(nenhuma?|n\/a|-)\.?$/i.test(resto)) itens.push(resto);
      continue;
    }
    if (!dentro) continue;
    if (/^- \S/.test(linha) || /^[A-Z]/.test(linha.trim())) break; // próxima seção de primeiro nível
    const m = /^\s+[-*+]\s+(.*)$/.exec(linha);
    if (m?.[1]) itens.push(m[1]);
  }
  return itens;
}

/** Assinatura da falha de um TEST REPORT (FAILED). */
export function assinaturaDoTester(relatorio: string): AssinaturaFalha {
  const itens = [...criteriosEmAberto(relatorio), ...itensDeFalhas(relatorio)];
  return unicos(itens.map(palavrasDoTitulo).filter((p) => p.length > 0));
}

/** Assinatura da falha de um REVIEW REPORT (REJECTED): findings, com a severidade. */
export function assinaturaDoReviewer(relatorio: string): AssinaturaFalha {
  // Tira o prefixo de localização (`arquivo:linha —`): o que identifica o achado é o texto, não onde ele aparece.
  const semLocal = (s: string): string => s.replace(/^\S+:\d+(?:-\d+)?\s*(?:—|-|:)\s*/, '');
  const itens = parseFindings(relatorio).map((f) => `${f.severidade} ${semLocal(f.linha)}`);
  return unicos(itens.map(palavrasDoTitulo).filter((p) => p.length > 0));
}

function unicos(conjuntos: string[][]): string[][] {
  const vistos = new Set<string>();
  return conjuntos.filter((c) => {
    const k = c.join('|');
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

function sobreposicao(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sb = new Set(b);
  const comuns = a.filter((p) => sb.has(p)).length;
  return comuns / Math.min(a.length, b.length);
}

/** `true` se as duas assinaturas representam o mesmo motivo de falha (ver o comentário do tipo). */
export function mesmoMotivo(a: AssinaturaFalha, b: AssinaturaFalha): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const casa = (x: string[], outra: AssinaturaFalha): boolean => outra.some((y) => sobreposicao(x, y) >= LIMIAR_SOBREPOSICAO);
  return a.every((x) => casa(x, b)) && b.every((y) => casa(y, a));
}

/** Texto curto da assinatura, para eventos e mensagens. */
export function descreverAssinatura(a: AssinaturaFalha): string {
  return a.map((p) => p.join(' ')).join(' | ');
}

// ------------------------------------------------------------------ critérios não verificáveis no plano (A-2)

/** Linhas da seção de critérios do plano que casam com algum padrão não verificável (regex, sem diferenciar caixa). */
export function criteriosNaoVerificaveis(secaoCriterios: string, padroes: string[]): string[] {
  if (padroes.length === 0) return [];
  const regexes = padroes.map((p) => new RegExp(p, 'i'));
  return linhasForaDeCodigo(secaoCriterios)
    .map((l) => l.trim())
    .filter((l) => /^(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?\S/.test(l) && l !== '')
    .filter((l) => regexes.some((r) => r.test(l)));
}
