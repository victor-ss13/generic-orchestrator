import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { argsClaude, ambienteClaude, classificarErroClaude, ISOLAMENTO_CLAUDE, modoClaude, parseClaudeJson } from '../../src/providers/claude.js';
import { argsAgy, classificarErroAgy, idModeloAgy, LIMITE_PROMPT_ARGV, modoAgy, parseAgyErrorLinha, parseAgyJson } from '../../src/providers/agy.js';
import { ProviderInputError, type RunRequest } from '../../src/providers/provider.js';

const FIX = (p: string) => readFileSync(fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url)), 'utf8');

function req(extra: Partial<RunRequest> = {}): RunRequest {
  return {
    model: 'gemini-3.8-flash',
    effort: 'low',
    role: 'classifier',
    prompt: 'Responda apenas OK.',
    cwd: '/tmp',
    mode: 'plan',
    timeoutMs: 60_000,
    rawDir: '/tmp/raw',
    rawName: 'x',
    ...extra,
  };
}

describe('mapeamento de modo (02 §1)', () => {
  it.each([
    ['plan', 'plan', 'plan'],
    ['edit', 'acceptEdits', 'accept-edits'],
    ['auto', 'auto', 'auto'],
  ] as const)('%s → claude %s, agy %s', (mode, c, a) => {
    expect(modoClaude(mode)).toBe(c);
    expect(modoAgy(mode)).toBe(a);
  });
});

describe('Claude: argumentos', () => {
  it('usa --model explícito, modo, JSON e isolamento de configuração (pendência 3)', () => {
    const args = argsClaude({ model: 'claude-haiku-5-5', mode: 'plan' });
    expect(args).toEqual(
      expect.arrayContaining(['-p', '--model', 'claude-haiku-5-5', '--permission-mode', 'plan', '--output-format', 'json', '--permission-prompts', 'none']),
    );
    expect(args.slice(-ISOLAMENTO_CLAUDE.length)).toEqual([...ISOLAMENTO_CLAUDE]);
  });

  it('não aceita esforço (fora da escada nesta fase)', () => {
    expect(() => argsClaude({ model: 'claude-haiku-5-5', mode: 'plan', effort: 'low' })).toThrow(ProviderInputError);
  });

  it('schema vai por --json-schema', () => {
    const args = argsClaude({ model: 'm', mode: 'plan', jsonSchema: { type: 'object' } });
    expect(args).toContain('--json-schema');
    expect(args[args.indexOf('--json-schema') + 1]).toBe('{"type":"object"}');
  });

  it('remove ANTHROPIC_API_KEY do ambiente (plano Pro, não API)', () => {
    process.env.ANTHROPIC_API_KEY = 'nao-usar';
    try {
      const env = ambienteClaude({ ORCH_TESTE: '1' });
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.ORCH_TESTE).toBe('1');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});

describe('Claude: classificação com fixtures reais do M0', () => {
  it('saída de sucesso não gera erro', () => {
    const json = parseClaudeJson(FIX('claude/haiku-plan-ok.json'));
    expect(classificarErroClaude({ timedOut: false, exitCode: 0, stdout: '', stderr: '', json })).toBeUndefined();
  });

  it('erro de login (M0, C12) vira auth', () => {
    const stdout = FIX('claude/auth-erro-sem-login.json');
    const json = parseClaudeJson(stdout);
    expect(classificarErroClaude({ timedOut: false, exitCode: 1, stdout, stderr: '', json })?.kind).toBe('auth');
  });

  it('timeout tem prioridade', () => {
    expect(classificarErroClaude({ timedOut: true, exitCode: 1, stdout: '', stderr: '', json: undefined })?.kind).toBe('timeout');
  });

  it('saída que não é JSON vira bad-output', () => {
    expect(classificarErroClaude({ timedOut: false, exitCode: 0, stdout: 'texto', stderr: '', json: undefined })?.kind).toBe('bad-output');
  });
});

describe('Antigravity: argumentos', () => {
  it('monta o ID com esforço como sufixo (pendência 1: ID completo até confirmar)', () => {
    expect(idModeloAgy('gemini-3.8-flash', 'low')).toBe('gemini-3.8-flash-low');
    expect(idModeloAgy('claude-sonnet-5-5', null)).toBe('claude-sonnet-5-5');
  });

  it('rejeita esforço fora de low/medium/high', () => {
    expect(() => idModeloAgy('x', 'turbo')).toThrow(ProviderInputError);
  });

  it('prompt vai por -p (argv), com --print-timeout abaixo do nosso timeout', () => {
    const args = argsAgy(req({ timeoutMs: 60_000 }));
    expect(args.slice(0, 2)).toEqual(['-p', 'Responda apenas OK.']);
    expect(args[args.indexOf('--print-timeout') + 1]).toBe('55s');
    expect(args[args.indexOf('--model') + 1]).toBe('gemini-3.8-flash-low');
  });

  it('edit vira --mode accept-edits', () => {
    expect(argsAgy(req({ mode: 'edit' }))[argsAgy(req({ mode: 'edit' })).indexOf('--mode') + 1]).toBe('accept-edits');
  });

  it('prompt longo demais para argv é recusado antes de executar', () => {
    expect(() => argsAgy(req({ prompt: 'x'.repeat(LIMITE_PROMPT_ARGV + 1) }))).toThrow(/plano B/);
  });
});

describe('Antigravity: classificação com fixtures reais do M0', () => {
  it('sucesso (A03) não gera erro', () => {
    const json = parseAgyJson(FIX('agy/flash-plan-ok.json'));
    expect(classificarErroAgy({ timedOut: false, exitCode: 0, json, stderr: '' })).toBeUndefined();
  });

  it('print-timeout (A08): exit 3 + AGY_ERROR vira timeout', () => {
    const stderr = FIX('agy/print-timeout.stderr');
    expect(parseAgyErrorLinha(stderr)?.status).toBe('DEADLINE_EXCEEDED');
    const json = parseAgyJson(FIX('agy/print-timeout.json'));
    expect(classificarErroAgy({ timedOut: false, exitCode: 3, json, stderr })?.kind).toBe('timeout');
  });

  it('cota é detectada só por padrão provisório (pendência 5)', () => {
    const stderr = 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","short_error":"quota"}';
    const json = { status: 'ERROR', response: '' };
    expect(classificarErroAgy({ timedOut: false, exitCode: 1, json, stderr })?.kind).toBe('quota');
  });
});
