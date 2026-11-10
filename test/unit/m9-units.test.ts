import { describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { ConfigError } from '../../src/core/errors.js';
import { calcularBackoffMs, calcularCooldown, extrairResetAt, formatarDuracao, preencherMensagem } from '../../src/core/cota.js';
import { classificarErroAgy } from '../../src/providers/agy.js';
import { classificarErroClaude } from '../../src/providers/claude.js';
import { compilarPadroes, PADROES_PROVISORIOS } from '../../src/providers/padroes.js';
import { baseWorkspace } from '../helpers/config.js';

// 10:00 no relógio LOCAL (os formatos "resets 3pm" são horários locais)
const AGORA = new Date(2026, 10, 10, 10, 0, 0, 0);
const local = (d: number, h: number, m = 0): number => new Date(2026, 10, d, h, m, 0, 0).getTime();

describe('extrairResetAt (formatos configuráveis)', async () => {
  const formatos = (await loadDefaults()).resetAtFormats;
  const ate = (t: string) => extrairResetAt(t, formatos, AGORA)?.getTime();

  it.each([
    ["You've hit your limit · resets 3pm", local(10, 15)],
    ['limit reached, resets 3:30pm', local(10, 15, 30)],
    ['resets 9am', local(11, 9)], // já passou hoje: amanhã
    ['resets 12am', local(11, 0)],
    ['resets 12pm', local(10, 12)],
    ['quota resets at 15:45', local(10, 15, 45)],
    ['RESOURCE_EXHAUSTED; retry after 120 seconds', AGORA.getTime() + 120_000],
    ['please try again in 5 minutes', AGORA.getTime() + 5 * 60_000],
    ['limit resets in 2 hours', AGORA.getTime() + 2 * 3_600_000],
    ['quota exhausted until 2026-11-10T18:00:00Z, sorry', Date.parse('2026-11-10T18:00:00Z')],
  ])('%j', (texto, esperado) => {
    expect(ate(texto)).toBe(esperado);
  });

  it.each([
    ['sem horário nenhum'],
    ['retry after 99999999 seconds'], // implausível (> 14 dias)
    ['até 2020-01-01T00:00:00Z'], // no passado
    ['resets 13pm'], // hora inválida
    [''],
  ])('ignora %j', (texto) => {
    expect(ate(texto)).toBeUndefined();
  });

  it('formato do workspace (vem primeiro) vence os padrões', () => {
    const f = [{ pattern: 'volte em (\\d+) dias?', kind: 'horas' as const }, ...formatos];
    expect(extrairResetAt('volte em 3 dias; resets 3pm', f, AGORA)?.getTime()).toBe(AGORA.getTime() + 3 * 3_600_000);
  });
});

describe('calcularCooldown / backoff / textos', async () => {
  const cfg = { ...(await loadDefaults()), quota: { defaultCooldownMin: 60 } };

  it('usa o resetAt da mensagem; sem ele, quota.defaultCooldownMin', () => {
    expect(calcularCooldown('resets 3pm', cfg, AGORA)).toEqual({ ate: new Date(local(10, 15)), origem: 'resetAt' });
    expect(calcularCooldown('erro qualquer', cfg, AGORA)).toEqual({ ate: new Date(AGORA.getTime() + 3_600_000), origem: 'padrao' });
    expect(calcularCooldown(undefined, cfg, AGORA).origem).toBe('padrao');
  });

  it('backoff exponencial com jitter em [50%, 100%] e teto', () => {
    expect(calcularBackoffMs(1, 1000, 60_000, 1)).toBe(1000);
    expect(calcularBackoffMs(2, 1000, 60_000, 1)).toBe(2000);
    expect(calcularBackoffMs(3, 1000, 60_000, 1)).toBe(4000);
    expect(calcularBackoffMs(3, 1000, 60_000, 0)).toBe(2000);
    expect(calcularBackoffMs(3, 1000, 60_000, 0.5)).toBe(3000);
    expect(calcularBackoffMs(20, 1000, 60_000, 1)).toBe(60_000);
  });

  it('formatarDuracao e preencherMensagem', () => {
    expect(formatarDuracao(45_000)).toBe('45 s');
    expect(formatarDuracao(12 * 60_000)).toBe('12 min');
    expect(formatarDuracao(65 * 60_000)).toBe('1 h 05 min');
    expect(formatarDuracao(-5)).toBe('0 s');
    expect(preencherMensagem('rode "orchestra resume {id}" ({bin}) {x}', { id: 'T1', bin: 'claude' })).toBe('rode "orchestra resume T1" (claude) {x}');
  });
});

describe('padrões de erro vêm da config', async () => {
  const defaults = await loadDefaults();
  const ws = () => baseWorkspace('/ws') as Record<string, unknown>;

  it('a cópia do código (PADROES_PROVISORIOS) é igual à de config/defaults.json', () => {
    expect(defaults.errorPatterns.claude).toEqual(PADROES_PROVISORIOS.claude);
    expect(defaults.errorPatterns.antigravity).toEqual(PADROES_PROVISORIOS.antigravity);
  });

  it('um padrão novo SÓ na config é reconhecido (colar a mensagem real do agy)', () => {
    const entrada = { timedOut: false, exitCode: 1, json: { status: 'ERROR', error: 'You have exhausted your capacity on this model.' }, stderr: '' };
    // sem o padrão: desconhecido
    expect(classificarErroAgy(entrada, compilarPadroes(defaults.errorPatterns.antigravity))?.kind).toBe('unknown');
    // com o padrão acrescentado na config do workspace
    const w = ws();
    w.errorPatterns = { antigravity: { quota: ['exhausted your capacity'] } };
    const cfg = resolveConfig(w, defaults, '/ws/orchestra.config.json');
    expect(classificarErroAgy(entrada, compilarPadroes(cfg.errorPatterns.antigravity))?.kind).toBe('quota');
    // os padrões dos defaults continuam valendo (acrescenta, não substitui)
    expect(cfg.errorPatterns.antigravity.quota).toEqual([...defaults.errorPatterns.antigravity.quota, 'exhausted your capacity']);
    expect(cfg.errorPatterns.claude).toEqual(defaults.errorPatterns.claude);
  });

  it('o mesmo vale para o Claude (rate-limit e auth)', () => {
    const w = ws();
    w.errorPatterns = { claude: { 'rate-limit': ['semana esgotada'], auth: ['sessão expirada'] } };
    const cfg = resolveConfig(w, defaults, '/ws/orchestra.config.json');
    const p = compilarPadroes(cfg.errorPatterns.claude);
    const json = (result: string) => ({ is_error: true, result });
    expect(classificarErroClaude({ timedOut: false, exitCode: 1, stdout: '', stderr: '', json: json('Semana esgotada, volte depois') }, p)?.kind).toBe('rate-limit');
    expect(classificarErroClaude({ timedOut: false, exitCode: 1, stdout: '', stderr: '', json: json('Sessão expirada') }, p)?.kind).toBe('auth');
  });

  it('o texto bruto do erro acompanha a classificação (para extrair o horário de reset)', () => {
    const e = classificarErroClaude({ timedOut: false, exitCode: 1, stdout: '', stderr: '', json: { is_error: true, result: "You've hit your limit · resets 3pm" } });
    expect(e).toMatchObject({ kind: 'rate-limit', detalhe: expect.stringContaining('resets 3pm') });
  });

  it('regex inválida é recusada com mensagem clara; formatos e mensagens do workspace são mesclados', () => {
    const ruim = ws();
    ruim.errorPatterns = { antigravity: { quota: ['(abre sem fechar'] } };
    expect(() => resolveConfig(ruim, defaults, '/ws/c.json')).toThrow(ConfigError);
    expect(() => resolveConfig(ruim, defaults, '/ws/c.json')).toThrow(/expressão regular inválida/);

    const w = ws();
    w.resetAtFormats = [{ pattern: 'volte em (\\d+) min', kind: 'minutos' }];
    w.messages = { auth: { claude: 'faça login: {id}' } };
    w.retries = { maxAttemptsPerCall: 2 };
    const cfg = resolveConfig(w, defaults, '/ws/c.json');
    expect(cfg.resetAtFormats[0]?.pattern).toBe('volte em (\\d+) min');
    expect(cfg.resetAtFormats.length).toBe(defaults.resetAtFormats.length + 1);
    expect(cfg.messages.auth.claude).toBe('faça login: {id}');
    expect(cfg.messages.auth.antigravity).toBe(defaults.messages.auth.antigravity);
    expect(cfg.retries.maxAttemptsPerCall).toBe(2);
    expect(cfg.retries.overloaded).toBe(3);
  });

  it('agy: rate-limit deixou de ser cota; timeout e auth continuam como antes', () => {
    const p = compilarPadroes(defaults.errorPatterns.antigravity);
    expect(classificarErroAgy({ timedOut: false, exitCode: 1, json: { status: 'ERROR', error: 'too many requests' }, stderr: '' }, p)?.kind).toBe('rate-limit');
    expect(classificarErroAgy({ timedOut: false, exitCode: 1, json: { status: 'ERROR', error: 'x' }, stderr: 'AGY_ERROR: {"status":"UNAUTHENTICATED"}' }, p)?.kind).toBe('auth');
    expect(classificarErroAgy({ timedOut: true, exitCode: null, json: undefined, stderr: '' }, p)?.kind).toBe('timeout');
    expect(classificarErroClaude({ timedOut: true, exitCode: null, stdout: '', stderr: '', json: undefined })?.kind).toBe('timeout');
  });
});
