import type { FormatoReset } from '../providers/padroes.js';

/**
 * Cooldown de pista por cota/rate-limit (M9). O horário em que a cota volta é extraído da mensagem de erro
 * por formatos configuráveis (`resetAtFormats`); sem horário, vale `quota.defaultCooldownMin`.
 * Funções puras: o relógio entra por parâmetro (testes sem esperas reais).
 */

/** Horário de reset mais distante aceito (acima disso a mensagem provavelmente foi mal lida). */
const MAX_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;

function proximaOcorrencia(hora: number, minuto: number, agora: Date): Date {
  const d = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate(), hora, minuto, 0, 0);
  if (d.getTime() <= agora.getTime()) d.setDate(d.getDate() + 1);
  return d;
}

/** Aplica um formato ao texto. Devolve a data de reset ou undefined se não casar ou for implausível. */
function aplicar(f: FormatoReset, texto: string, agora: Date): Date | undefined {
  const m = new RegExp(f.pattern, 'i').exec(texto);
  if (!m) return undefined;
  const n = (i: number): number => Number(m[i]);
  let ate: Date | undefined;
  switch (f.kind) {
    case 'iso': {
      const t = Date.parse(m[1] ?? '');
      ate = Number.isNaN(t) ? undefined : new Date(t);
      break;
    }
    case 'segundos':
      ate = new Date(agora.getTime() + n(1) * 1000);
      break;
    case 'minutos':
      ate = new Date(agora.getTime() + n(1) * 60_000);
      break;
    case 'horas':
      ate = new Date(agora.getTime() + n(1) * 3_600_000);
      break;
    case 'hora12': {
      const h12 = n(1) % 12;
      const pm = (m[3] ?? '').toLowerCase() === 'pm';
      if (n(1) < 1 || n(1) > 12) return undefined;
      ate = proximaOcorrencia(h12 + (pm ? 12 : 0), m[2] ? n(2) : 0, agora);
      break;
    }
    case 'hora24':
      if (n(1) > 23 || n(2) > 59) return undefined;
      ate = proximaOcorrencia(n(1), n(2), agora);
      break;
  }
  if (!ate || Number.isNaN(ate.getTime())) return undefined;
  const dif = ate.getTime() - agora.getTime();
  return dif > 0 && dif <= MAX_COOLDOWN_MS ? ate : undefined;
}

/** Primeiro formato que casar (e resultar numa data futura plausível) vence. */
export function extrairResetAt(texto: string, formatos: readonly FormatoReset[], agora: Date): Date | undefined {
  for (const f of formatos) {
    const r = aplicar(f, texto, agora);
    if (r) return r;
  }
  return undefined;
}

export interface Cooldown {
  ate: Date;
  /** `resetAt` = horário extraído da mensagem; `padrao` = `quota.defaultCooldownMin`. */
  origem: 'resetAt' | 'padrao';
}

export function calcularCooldown(
  texto: string | undefined,
  cfg: { resetAtFormats: readonly FormatoReset[]; quota: { defaultCooldownMin: number } },
  agora: Date,
): Cooldown {
  const r = texto ? extrairResetAt(texto, cfg.resetAtFormats, agora) : undefined;
  if (r) return { ate: r, origem: 'resetAt' };
  return { ate: new Date(agora.getTime() + cfg.quota.defaultCooldownMin * 60_000), origem: 'padrao' };
}

/** Backoff exponencial com jitter: base·2^(n-1), limitado a `max`, multiplicado por um fator em [0,5; 1,0]. */
export function calcularBackoffMs(tentativa: number, base: number, max: number, aleatorio: number): number {
  const bruto = Math.min(max, base * 2 ** Math.max(0, tentativa - 1));
  return Math.round(bruto * (0.5 + 0.5 * Math.min(1, Math.max(0, aleatorio))));
}

/** "1 h 05 min", "12 min", "45 s". */
export function formatarDuracao(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

/** Preenche {id}, {bin}, {erro} em uma mensagem configurável. */
export function preencherMensagem(modelo: string, valores: Record<string, string>): string {
  return modelo.replace(/\{(\w+)\}/g, (_t, k: string) => valores[k] ?? `{${k}}`);
}
