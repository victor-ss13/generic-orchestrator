import { describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { proximoDegrau, resolverRota, rotaDeFallback } from '../../src/core/router.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

const defaults = await loadDefaults();
const cfg: ResolvedConfig = resolveConfig(baseWorkspace(raizFicticia()), defaults, 't.json');

describe('resolverRota (tier → provider, modelo, esforço, pista)', () => {
  it('tier 1: Haiku na pista claude, sem esforço', () => {
    expect(resolverRota(cfg, 1)).toMatchObject({ provider: 'claude', model: 'claude-haiku-5-5', effort: null, lane: 'claude' });
  });

  it('tier 2: Flash com esforço low, na pista antigravity', () => {
    expect(resolverRota(cfg, 2)).toEqual({
      tier: 2,
      provider: 'antigravity',
      model: 'gemini-3.8-flash',
      effort: 'low',
      lane: 'antigravity',
    });
  });

  it('tier 3 carrega o fallback de cota para o Claude Sonnet', () => {
    const r = resolverRota(cfg, 3);
    expect(r.fallback).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5', on: ['quota'] });
  });

  it('tier inexistente lança erro', () => {
    expect(() => resolverRota(cfg, 8)).toThrow(/não existe/);
  });
});

describe('rotaDeFallback (tier 3 → Claude Sonnet, na pista claude)', () => {
  it('troca a ferramenta e a pista; sem esforço', () => {
    expect(rotaDeFallback(resolverRota(cfg, 3))).toEqual({
      tier: 3,
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      effort: null,
      lane: 'claude',
    });
  });

  it('tier sem fallback devolve undefined', () => {
    expect(rotaDeFallback(resolverRota(cfg, 1))).toBeUndefined();
  });
});

describe('proximoDegrau (D13: esforço antes de subir de tier, sempre na mesma ferramenta)', () => {
  it('antigravity: cada tier sobe o esforço até o teto antes de ir ao próximo tier', () => {
    const passos: string[] = [];
    let r = resolverRota(cfg, 2);
    for (let i = 0; i < 10; i++) {
      const n = proximoDegrau(cfg, r);
      if (!n) break;
      passos.push(`${n.tier}/${n.model}/${n.effort}`);
      r = n;
    }
    expect(passos).toEqual([
      '2/gemini-3.8-flash/medium',
      '2/gemini-3.8-flash/high',
      '3/claude-sonnet-5-5/medium',
      '3/claude-sonnet-5-5/high',
      '4/gemini-4-hydrogen/medium',
      '4/gemini-4-hydrogen/high',
      '6/gemini-4-argon/medium',
      '6/gemini-4-argon/high',
    ]);
  });

  it('nunca troca de ferramenta: claude tier 1 → tier 5 → tier 7 → fim', () => {
    const passos: number[] = [];
    let r = resolverRota(cfg, 1);
    for (let i = 0; i < 10; i++) {
      const n = proximoDegrau(cfg, r);
      if (!n) break;
      passos.push(n.tier);
      expect(n.provider).toBe('claude');
      r = n;
    }
    expect(passos).toEqual([5, 7]);
  });

  it('tier 6 (agy, medium, max high) sobe primeiro o esforço e depois termina', () => {
    const r = proximoDegrau(cfg, resolverRota(cfg, 6));
    expect(r).toMatchObject({ tier: 6, effort: 'high' });
    expect(proximoDegrau(cfg, r!)).toBeUndefined();
  });
});
