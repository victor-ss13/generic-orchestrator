import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedConfig } from '../../src/config/load.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { lerEventos, lerTarefa, pastaTarefa } from '../../src/core/state.js';
import {
  criarAmbiente,
  devReport,
  editaProducao,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/**
 * M10a (bloco A): quebra-loop por motivo repetido (A-1), critérios verificáveis no plano (A-2), teto de tier (A-3)
 * e teto de chamadas reais (A-4), tudo imposto pelo código. Só CLIs falsas; nenhuma chamada real.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let amb: Ambiente;
beforeAll(async () => {
  amb = await criarAmbiente();
});
afterAll(async () => {
  await amb.destruir();
});
beforeEach(async () => {
  await amb.reset();
});

const deps = (): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });

/** Config do ambiente com ajustes de limites/roteamento/pipeline. */
function cfgCom(ajuste: {
  limits?: Partial<ResolvedConfig['limits']>;
  routing?: Partial<ResolvedConfig['routing']>;
  pipeline?: Partial<ResolvedConfig['pipeline']>;
}): ResolvedConfig {
  return {
    ...amb.cfg,
    limits: { ...amb.cfg.limits, ...ajuste.limits },
    routing: { ...amb.cfg.routing, ...ajuste.routing },
    pipeline: { ...amb.cfg.pipeline, ...ajuste.pipeline },
  };
}
const rodar = (descricao: string, opts: Partial<OpcoesRun> = {}, cfg: ResolvedConfig = amb.cfg) => executarRun(cfg, { descricao, ...opts }, deps());
const eventos = (id: string) => lerEventos(amb.cfg.stateDir, id);

const planner = (plano = PLANO_SEM_MIGRATION): PassoRoteiro => ({ text: plano });
const dev = (lane: 'claude' | 'antigravity'): PassoRoteiro => ({ text: devReport('{{iter}}'), writes: editaProducao(amb.wt('app', lane), 'dev-{{iter}}') });
const rev = (status: 'APPROVED' | 'REJECTED'): PassoRoteiro => ({ text: reviewReport('{{iter}}', status) });

/** TEST REPORT FAILED com um critério em aberto e o item de "Falhas", com o título dado. */
const testeFalhou = (aberto: string, falha: string): PassoRoteiro => ({
  text: ['TEST REPORT (ITER {{iter}})', '- Critérios de aceite:', `  - [ ] ${aberto}`, '- Falhas:', `  - ${falha}`, 'TEST STATUS: FAILED', ''].join('\n'),
});
const BOM_1 = testeFalhou('BOM UTF-8 — não verificado: a leitura remove o BOM.', 'Critério "BOM UTF-8 sem BOM" não verificável com as ferramentas liberadas — AMBIENTE.');
const BOM_2 = testeFalhou('UTF-8 sem BOM: não verificado, nenhum comando lê bytes.', 'Critério "UTF-8 sem BOM" não verificável com as ferramentas liberadas — AMBIENTE.');
const BOM_3 = testeFalhou('UTF-8 sem BOM não verificado (de novo).', 'Critério "UTF-8 sem BOM" não verificável — AMBIENTE.');
const OUTRO = testeFalhou('O build da solution passa sem erros novos.', 'Erro de compilação em Servico: nome inexistente no contexto.');
const PASSA: PassoRoteiro = { text: testReport('{{iter}}', 'PASSED') };

describe('A-1: quebra-loop quando o mesmo motivo de falha se repete', () => {
  it('Tester falha 2x pelo mesmo motivo (palavras diferentes): para com repeated_failure, sem 3ª iteração', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude'), dev('claude')], reviewer: [rev('APPROVED'), rev('APPROVED'), rev('APPROVED')], tester: [BOM_1, BOM_2, BOM_3, PASSA] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('repeated_failure');
    expect(t.iteration).toBe(2); // não avançou para a iteração 3
    expect(t.detalhe).toContain('falhou 2 vezes seguidas pelo mesmo motivo');
    const chamadas = await amb.chamadas();
    expect(chamadas.filter((c) => c.papel === 'developer')).toHaveLength(2);
    expect(chamadas.filter((c) => c.papel === 'tester')).toHaveLength(2);
    const ev = (await eventos(t.id)).find((e) => e.event === 'repeated_failure');
    expect(ev).toMatchObject({ role: 'tester', iter: 2, vezes: 2, limite: 2 });
    expect(t.falhasConsecutivas?.tester?.n).toBe(2);
    expect(await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).toContain('repeated_failure');
  });

  it('controle: motivos diferentes não disparam (segue até passar na iteração 3)', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude'), dev('claude')], reviewer: [rev('APPROVED'), rev('APPROVED'), rev('APPROVED')], tester: [BOM_1, OUTRO, PASSA] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('done');
    expect(t.iteration).toBe(3);
    expect((await eventos(t.id)).some((e) => e.event === 'repeated_failure')).toBe(false);
  });

  it('o limite é configurável: limits.maxRepeatedFailure = 3 só para na 3ª falha igual', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude'), dev('claude'), dev('claude')], reviewer: [rev('APPROVED'), rev('APPROVED'), rev('APPROVED'), rev('APPROVED')], tester: [BOM_1, BOM_2, BOM_3, PASSA] });
    const t = await rodar('x', { tier: 2 }, cfgCom({ limits: { maxRepeatedFailure: 3 } }));
    expect(t.motivo).toBe('repeated_failure');
    expect(t.iteration).toBe(3);
    expect((await amb.chamadas()).filter((c) => c.papel === 'tester')).toHaveLength(3);
  });

  it('maxRepeatedFailure = 0 desliga a checagem', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude'), dev('claude')], reviewer: [rev('APPROVED'), rev('APPROVED'), rev('APPROVED')], tester: [BOM_1, BOM_2, PASSA] });
    const t = await rodar('x', { tier: 2 }, cfgCom({ limits: { maxRepeatedFailure: 0 } }));
    expect(t.status).toBe('done');
    expect(t.iteration).toBe(3);
  });

  it('simetria: Reviewer rejeitando 2x pelo mesmo achado (outra linha) também para', async () => {
    const r = (linha: number): PassoRoteiro => ({ text: `REVIEW REPORT (ITER {{iter}})\n[F1][MAJOR] src/a.ts:${linha} — falta validar a entrada — corrigir\nREVIEW STATUS: REJECTED\n` });
    await amb.roteiro({ planner: [planner()], developer: [dev('claude'), dev('claude')], reviewer: [r(10), r(55)], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 });
    expect(t.motivo).toBe('repeated_failure');
    expect(t.iteration).toBe(2);
    expect((await eventos(t.id)).find((e) => e.event === 'repeated_failure')).toMatchObject({ role: 'reviewer', vezes: 2 });
    expect((await amb.chamadas()).filter((c) => c.papel === 'tester')).toHaveLength(0);
  });
});

describe('A-2: critérios de aceite verificáveis no plano', () => {
  const planoComBom = PLANO_SEM_MIGRATION.replace('- compila', '- Arquivo em UTF-8 sem BOM, com acentos preservados');

  it('o handoff do Planner traz a regra e os comandos do Tester', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 });
    const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-planner.md'), 'utf8');
    expect(h).toContain('Critérios de aceite verificáveis');
    expect(h).toContain('NÃO exija verificações de bytes, BOM, encoding');
    expect(h).toContain('Comandos do Tester:');
    expect(h).toContain('git -C');
  });

  it('critério de BOM no plano: reprompt ao Planner; o plano corrigido segue (2 chamadas do Planner)', async () => {
    await amb.roteiro({ planner: [planner(planoComBom), planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('done');
    expect((await amb.chamadas()).filter((c) => c.papel === 'planner')).toHaveLength(2);
    const rp = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-planner-reprompt-1.md'), 'utf8');
    expect(rp).toContain('não consegue fazer com os comandos');
    expect(rp).toContain('UTF-8 sem BOM');
    expect((await eventos(t.id)).find((e) => e.event === 'reprompt')?.motivo).toContain('não verificável');
  });

  it('o Planner insiste: needs_user unverifiable_criteria, sem Developer', async () => {
    await amb.roteiro({ planner: [planner(planoComBom), planner(planoComBom)], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('unverifiable_criteria');
    expect((await amb.chamadas()).filter((c) => c.papel === 'developer')).toHaveLength(0);
  });

  it('lista de padrões vazia desliga a validação', async () => {
    await amb.roteiro({ planner: [planner(planoComBom)], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 }, cfgCom({ pipeline: { unverifiableCriteriaPatterns: [] } }));
    expect(t.status).toBe('done');
    expect((await amb.chamadas()).filter((c) => c.papel === 'planner')).toHaveLength(1);
  });
});

describe('A-3: teto de tier imposto pelo código', () => {
  const rejeita = () => ({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED')], tester: [PASSA] });

  it('config: a escalada da iteração 3 passaria de claude tier 2 para o tier 5; para ANTES da chamada', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 2 }, cfgCom({ limits: { maxRepeatedFailure: 0 }, routing: { maxTierByLane: { claude: 2 } } }));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('tier_ceiling');
    expect(t.detalhe).toContain('teto de tier 2 da pista claude');
    const modelos = (await amb.chamadas()).map((c) => c.model);
    expect(modelos.length).toBe(7); // planner + 3 × (developer, reviewer)
    expect(modelos.every((m) => m === 'claude-haiku-5-5')).toBe(true); // nenhuma chamada acima do teto
    expect((await eventos(t.id)).find((e) => e.event === 'tier_ceiling')).toMatchObject({ tier: 5, lane: 'claude', teto: 2 });
  });

  it('flag --max-tier (por run) faz o mesmo, sem config', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 2, maxTier: { claude: 2 } }, cfgCom({ limits: { maxRepeatedFailure: 0 } }));
    expect(t.motivo).toBe('tier_ceiling');
    expect(t.limitesRun?.maxTier).toEqual({ claude: 2 });
    expect((await amb.chamadas()).every((c) => c.model === 'claude-haiku-5-5')).toBe(true);
  });

  it('vale o mais restritivo entre a config e a flag', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('antigravity')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 3, maxTier: { antigravity: 2 } }, cfgCom({ routing: { maxTierByLane: { antigravity: 4 } } }));
    expect(t.motivo).toBe('tier_ceiling'); // rota inicial (tier 3) já está acima do teto 2
    expect(await amb.chamadas()).toHaveLength(0);
  });

  it('rota inicial acima do teto (--tier 5, teto claude 2): zero chamadas', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 5 }, cfgCom({ routing: { maxTierByLane: { claude: 2 } } }));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('tier_ceiling');
    expect(await amb.chamadas()).toHaveLength(0);
  });

  it('fallback de cota do tier 4 para o Claude Sonnet (tier 5) respeita o teto da pista Claude', async () => {
    await amb.roteiro({ planner: [planner()], developer: [{ error: 'quota' }, dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 4 }, cfgCom({ routing: { maxTierByLane: { claude: 2 } } }));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('tier_ceiling');
    expect((await amb.chamadas()).filter((c) => c.provedor === 'claude')).toHaveLength(0);
    expect((await eventos(t.id)).some((e) => e.event === 'fallback_applied')).toBe(false);
  });

  it('sem teto nada muda: a mesma escalada acontece (controle)', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2 }, cfgCom({ limits: { maxRepeatedFailure: 0 } }));
    expect(t.status).toBe('done');
    expect((await amb.chamadas()).filter((c) => c.papel === 'developer').map((c) => c.model)).toEqual([
      'claude-haiku-5-5', 'claude-haiku-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5',
    ]);
  });
});

describe('A-4: teto de chamadas reais imposto pelo código', () => {
  const rejeita = () => ({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED')], tester: [PASSA] });

  it('para limpo ANTES da chamada que ultrapassaria o teto; a contagem persiste e aparece nos eventos e no resumo', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 2, maxCalls: { claude: 3 } }, cfgCom({ limits: { maxRepeatedFailure: 0 } }));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('call_cap');
    expect(t.detalhe).toContain('3 de 3');
    expect(await amb.chamadas()).toHaveLength(3); // planner, developer, reviewer: a 4ª não foi feita
    expect(t.chamadasReais).toEqual({ claude: 3, antigravity: 0 });
    const ev = await eventos(t.id);
    const iniciadas = ev.filter((e) => e.event === 'role_started');
    expect(iniciadas.map((e) => [e.chamada, e.teto])).toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(ev.find((e) => e.event === 'call_cap_reached')).toMatchObject({ ferramenta: 'claude', feitas: 3, teto: 3 });
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('claude 3 (teto 3); antigravity 0 (sem teto)');
  });

  it('config (limits.maxRealCallsPerRun) e flag valem juntos: vence o mais restritivo', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 2, maxCalls: { claude: 5 } }, cfgCom({ limits: { maxRepeatedFailure: 0, maxRealCallsPerRun: { claude: 2 } } }));
    expect(t.motivo).toBe('call_cap');
    expect(t.chamadasReais?.claude).toBe(2);
    expect(await amb.chamadas()).toHaveLength(2);
  });

  it('o teto é por ferramenta: o teto do agy não limita o Claude', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2, maxCalls: { antigravity: 1 } });
    expect(t.status).toBe('done');
    expect(t.chamadasReais).toEqual({ claude: 4, antigravity: 0 });
  });

  it('o reprompt de formato conta como chamada real', async () => {
    await amb.roteiro({ planner: [{ text: '# PLANO — incompleto\n## 1. x\n' }, planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { tier: 2, maxCalls: { claude: 1 } });
    expect(t.motivo).toBe('call_cap');
    expect(await amb.chamadas()).toHaveLength(1); // o reprompt (2ª chamada) foi barrado
  });

  it('a chamada do classificador também conta (e o planner seguinte é barrado)', async () => {
    await amb.roteiro({ classifier: [{ structured: { tier: 1, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'x' } }], planner: [planner()], developer: [dev('antigravity')], reviewer: [rev('APPROVED')], tester: [PASSA] });
    const t = await rodar('x', { maxCalls: { antigravity: 1 } });
    expect(t.motivo).toBe('call_cap');
    expect(t.chamadasReais).toEqual({ claude: 0, antigravity: 1 });
    const chamadas = await amb.chamadas();
    expect(chamadas.map((c) => c.papel)).toEqual(['classifier']);
  });

  it('resume não zera a contagem: o teto vale para o run inteiro (continua parado, sem chamadas novas)', async () => {
    await amb.roteiro(rejeita());
    const t = await rodar('x', { tier: 2, maxCalls: { claude: 3 } }, cfgCom({ limits: { maxRepeatedFailure: 0 } }));
    expect(t.motivo).toBe('call_cap');
    const de = await retomarTarefa(cfgCom({ limits: { maxRepeatedFailure: 0 } }), t.id, deps());
    expect(de.motivo).toBe('call_cap');
    expect(await amb.chamadas()).toHaveLength(3);
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.chamadasReais?.claude).toBe(3);
  });
});
