/**
 * Padrões (regex) de erro por provider (M9). Vêm da config (`errorPatterns`, com os padrões provisórios em
 * config/defaults.json) para que a mensagem REAL de cota do agy (pendência 5, TODO(quota-real)) possa ser
 * acrescentada no `orchestra.config.json` sem alterar código. Os padrões do workspace são ACRESCENTADOS aos
 * dos defaults.
 */

export const TIPOS_ERRO_PADRAO = ['quota', 'rate-limit', 'overloaded', 'auth'] as const;
export type TipoErroPadrao = (typeof TIPOS_ERRO_PADRAO)[number];

export type PadroesTexto = Record<TipoErroPadrao, string[]>;
export type PadroesErro = Record<TipoErroPadrao, RegExp[]>;

/**
 * Cópia dos padrões de config/defaults.json usada quando um provider é criado sem config (testes unitários).
 * Um teste garante que as duas listas não divergem.
 */
export const PADROES_PROVISORIOS: { claude: PadroesTexto; antigravity: PadroesTexto } = {
  claude: {
    quota: [],
    'rate-limit': ['hit your limit', 'usage limit', 'rate limit', '5-hour limit', 'limit reached'],
    overloaded: ['overloaded'],
    auth: ['not logged in', 'please run /login', 'invalid api key', 'authentication'],
  },
  antigravity: {
    // TODO(quota-real): padrão provisório; colar a mensagem real em errorPatterns.antigravity.quota da config.
    quota: ['RESOURCE_EXHAUSTED', 'quota', 'usage limit', 'limit exceeded'],
    'rate-limit': ['rate limit', 'too many requests', '\\b429\\b'],
    overloaded: ['overloaded', 'UNAVAILABLE'],
    auth: ['UNAUTHENTICATED', 'not logged in', 'login', 'credential'],
  },
};

/** Compila as regex (sempre sem diferenciar maiúsculas). Padrão inválido lança: a config já o recusa antes. */
export function compilarPadroes(t: PadroesTexto): PadroesErro {
  const out = {} as PadroesErro;
  for (const tipo of TIPOS_ERRO_PADRAO) out[tipo] = (t[tipo] ?? []).map((p) => new RegExp(p, 'i'));
  return out;
}

export function casaAlgum(regexes: RegExp[], texto: string): boolean {
  return regexes.some((r) => r.test(texto));
}

export function padraoEhValido(p: string): boolean {
  try {
    new RegExp(p, 'i');
    return true;
  } catch {
    return false;
  }
}

/** Formato de horário de reset extraível da mensagem de erro (ver core/cota.ts). */
export interface FormatoReset {
  pattern: string;
  kind: 'iso' | 'segundos' | 'minutos' | 'horas' | 'hora12' | 'hora24';
}
