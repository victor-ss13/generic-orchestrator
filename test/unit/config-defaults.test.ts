import { describe, expect, it } from 'vitest';
import { loadDefaults } from '../../src/config/load.js';

describe('config/defaults.json', () => {
  it('é válido e tem sete degraus, um por tier', async () => {
    const d = await loadDefaults();
    expect(d.ladder.map((e) => e.tier).sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('tier 3 tem fallback de cota para o Claude', async () => {
    const d = await loadDefaults();
    const t3 = d.ladder.find((e) => e.tier === 3);
    expect(t3?.fallback).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5', on: ['quota'] });
  });

  it('usa IDs completos no Claude e esforço separado no agy', async () => {
    const d = await loadDefaults();
    const claude = d.ladder.filter((e) => e.provider === 'claude').map((e) => e.model);
    expect(claude).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
    const flash = d.ladder.find((e) => e.tier === 2);
    expect(flash).toMatchObject({ model: 'gemini-3.8-flash', effort: 'low', maxEffort: 'high' });
  });

  it('pisos e defaultTier batem com 02 §2', async () => {
    const d = await loadDefaults();
    expect(d.routing).toEqual({
      defaultTier: 4,
      floors: { needsSchemaChange: 4, crossRepo: 5 },
      escalateAfterIteration: 3,
      maxTierByLane: {},
    });
    expect(d.pipeline.maxIterations).toBe(5);
  });
});
