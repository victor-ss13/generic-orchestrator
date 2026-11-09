import type { ResolvedConfig } from '../config/load.js';
import { EFFORT_RANK, type Effort, type LadderEntry } from '../config/schema.js';
import type { ProviderId } from '../providers/provider.js';

/**
 * Rota de um tier: provider, modelo, esforço e pista (D5: pista = ferramenta na Fase 1).
 * `fallback` só existe no tier 4 (cota do Antigravity → Claude Sonnet).
 */
export interface Rota {
  tier: number;
  provider: ProviderId;
  model: string;
  effort: Effort | null;
  lane: ProviderId;
  fallback?: { provider: ProviderId; model: string; on: string[] };
}

function deEntrada(e: LadderEntry): Rota {
  const rota: Rota = {
    tier: e.tier,
    provider: e.provider,
    model: e.model,
    effort: e.effort ?? null,
    lane: e.provider,
  };
  if (e.fallback) rota.fallback = { provider: e.fallback.provider, model: e.fallback.model, on: e.fallback.on };
  return rota;
}

/** Rota primária de um tier (D6: o tier decide a pista). */
export function resolverRota(cfg: Pick<ResolvedConfig, 'ladder'>, tier: number): Rota {
  const entrada = cfg.ladder.find((e) => e.tier === tier);
  if (!entrada) throw new Error(`tier ${tier} não existe na escada`);
  return deEntrada(entrada);
}

/**
 * Rota de fallback de cota do tier (01 §8): troca de ferramenta, na pista da ferramenta de fallback.
 * Devolve undefined se o degrau não tem fallback.
 */
export function rotaDeFallback(rota: Rota): Rota | undefined {
  if (!rota.fallback) return undefined;
  return {
    tier: rota.tier,
    provider: rota.fallback.provider,
    model: rota.fallback.model,
    effort: null, // o Claude nesta fase não usa esforço na escada
    lane: rota.fallback.provider,
  };
}

/**
 * Próximo degrau de escalada dentro da MESMA ferramenta (D13): primeiro sobe o esforço
 * até `maxEffort` (ex.: Argon medium → high); depois sobe para o próximo tier da mesma ferramenta.
 * Devolve undefined quando não há degrau acima na mesma ferramenta.
 */
export function proximoDegrau(cfg: Pick<ResolvedConfig, 'ladder'>, rota: Rota): Rota | undefined {
  const entrada = cfg.ladder.find((e) => e.tier === rota.tier);
  const maxEsforco = entrada?.maxEffort ?? null;
  if (rota.effort && maxEsforco && EFFORT_RANK[rota.effort] < EFFORT_RANK[maxEsforco]) {
    const proximo = (Object.keys(EFFORT_RANK) as Effort[]).find((e) => EFFORT_RANK[e] === EFFORT_RANK[rota.effort!] + 1);
    if (proximo) return { ...rota, effort: proximo };
  }
  const acima = cfg.ladder
    .filter((e) => e.provider === rota.provider && e.tier > rota.tier)
    .sort((a, b) => a.tier - b.tier)[0];
  return acima ? deEntrada(acima) : undefined;
}
