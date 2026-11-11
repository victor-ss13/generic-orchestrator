import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarProviderAgy } from '../../src/providers/agy.js';
import { criarProviderClaude } from '../../src/providers/claude.js';
import type { Provider, RunRequest } from '../../src/providers/provider.js';
import { criarFakeBin } from '../helpers/fake-bin.js';
import { usarTimeouts } from '../helpers/timeouts.js';

usarTimeouts('lento');

/**
 * Integração: providers contra as CLIs falsas (test/fake-cli). Nunca cota real.
 * No Windows, os bins são shims .cmd: o caminho testado é o de cmd.exe (U11).
 */
let raiz: string;
let fakeClaude: string;
let fakeAgy: string;

beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-prov-'));
  fakeClaude = criarFakeBin(raiz, 'claude');
  fakeAgy = criarFakeBin(raiz, 'agy');
});

afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

function req(cenario: string, extra: Partial<RunRequest> = {}, nome = 'run'): RunRequest {
  return {
    model: 'x',
    role: 'developer',
    prompt: 'Responda apenas OK.',
    cwd: raiz,
    mode: 'plan',
    timeoutMs: 30_000,
    rawDir: join(raiz, 'raw'),
    rawName: `${nome}-${cenario}`,
    env: { ORCH_FAKE_SCENARIO: cenario },
    ...extra,
  };
}

const vivo = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('provider claude × fake', () => {
  let claude: Provider;
  beforeAll(() => {
    claude = criarProviderClaude(fakeClaude);
  });

  it('sucesso: texto final, modelo usado e arquivos brutos gravados', async () => {
    const r = await claude.run(req('ok', { model: 'claude-haiku-5-5' }));
    expect(r.ok).toBe(true);
    expect(r.text).toBe('OK');
    expect(r.modelsUsed).toEqual(['claude-haiku-5-5']);
    await expect(stat(r.rawPaths.stdout)).resolves.toBeDefined();
  });

  it('prompt chega pelo stdin, não pelo argv', async () => {
    const r = await claude.run(req('eco-stdin', { prompt: 'pergunta: 2 + 2 = 4, ok?' }));
    expect(r.text).toBe('pergunta: 2 + 2 = 4, ok?');
  });

  it('flags de isolamento, modo e permissões vão na linha de comando', async () => {
    const r = await claude.run(req('eco-args', { model: 'claude-haiku-5-5', mode: 'edit' }));
    const args = JSON.parse(r.text) as string[];
    expect(args).toEqual(expect.arrayContaining(['--model', 'claude-haiku-5-5', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none']));
    expect(args.join(' ')).toContain('--setting-sources project,local');
  });

  it('saída estruturada com schema (sem shim); com shim .cmd, recusa com bad-input (U11)', async () => {
    const r = await claude.run(req('schema', { jsonSchema: { type: 'object' } }));
    if (process.platform === 'win32') {
      // O schema do Claude vai por argv com aspas: o shim .cmd recusa antes de executar.
      expect(r.error?.kind).toBe('bad-input');
      expect(r.error?.message).toContain('shim .cmd');
    } else {
      expect(r.ok).toBe(true);
      expect(r.structured).toMatchObject({ tier: 1 });
    }
  });

  it('login ausente (M0, C12) → auth', async () => {
    const r = await claude.run(req('auth'));
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe('auth');
  });

  it('limite do plano → rate-limit', async () => {
    const r = await claude.run(req('rate-limit'));
    expect(r.error?.kind).toBe('rate-limit');
  });

  it('saída malformada → bad-output', async () => {
    const r = await claude.run(req('malformado'));
    expect(r.error?.kind).toBe('bad-output');
  });

  it('timeout: mata a árvore inteira (processo-neto também morre)', async () => {
    const pidFile = join(raiz, 'neto-claude.pid');
    const r = await claude.run(req('hang', { timeoutMs: 1500, env: { ORCH_FAKE_SCENARIO: 'hang', ORCH_FAKE_PIDFILE: pidFile } }, 'tree'));
    expect(r.timedOut).toBe(true);
    expect(r.error?.kind).toBe('timeout');
    const pid = Number((await readFile(pidFile, 'utf8')).trim());
    expect(pid).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 300));
    expect(vivo(pid)).toBe(false);
  });

  it('cancelamento por AbortSignal encerra o processo', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 800);
    const r = await claude.run(req('hang', { timeoutMs: 20_000, signal: ac.signal }, 'abort'));
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(false);
    expect(r.error?.message).toContain('cancelada');
  });

});

describe('provider antigravity × fake', () => {
  let agy: Provider;
  beforeAll(() => {
    agy = criarProviderAgy(fakeAgy);
  });

  it('sucesso: resposta em response, modelo com esforço no ID', async () => {
    const r = await agy.run(req('ok', { model: 'gemini-3.8-flash', effort: 'low' }));
    expect(r.ok).toBe(true);
    expect(r.text.trim()).toBe('OK');
  });

  it('flags do agy (modelo com esforço, --mode, --print-timeout)', async () => {
    const r = await agy.run(req('eco-args', { model: 'gemini-3.8-flash', effort: 'low', mode: 'edit', timeoutMs: 6000 }));
    const args = JSON.parse(r.text) as string[];
    expect(args[args.indexOf('--model') + 1]).toBe('gemini-3.8-flash-low');
    expect(args[args.indexOf('--mode') + 1]).toBe('accept-edits');
    expect(args[args.indexOf('--print-timeout') + 1]).toBe('1s');
  });

  it('saída estruturada com schema', async () => {
    const r = await agy.run(req('schema', { model: 'gemini-3.8-flash', effort: 'low', jsonSchema: { type: 'object' } }));
    expect(r.structured).toMatchObject({ tier: 1 });
  });

  it('print-timeout do agy → timeout', async () => {
    const r = await agy.run(req('timeout', { model: 'gemini-3.8-flash', effort: 'low' }));
    expect(r.error?.kind).toBe('timeout');
    expect(r.exitCode).toBe(3);
  });

  it('cota (PROVISÓRIO, pendência 5) → quota', async () => {
    const r = await agy.run(req('quota', { model: 'gemini-3.8-flash', effort: 'low' }));
    expect(r.error?.kind).toBe('quota');
  });

  it('login ausente → auth', async () => {
    const r = await agy.run(req('auth', { model: 'gemini-3.8-flash', effort: 'low' }));
    expect(r.error?.kind).toBe('auth');
  });

  it('saída sem JSON → bad-output', async () => {
    const r = await agy.run(req('malformado', { model: 'gemini-3.8-flash', effort: 'low' }));
    expect(r.error?.kind).toBe('bad-output');
  });

  it('timeout do harness mata a árvore (processo-neto morre)', async () => {
    const pidFile = join(raiz, 'neto-agy.pid');
    const r = await agy.run(
      req('hang', { model: 'gemini-3.8-flash', effort: 'low', timeoutMs: 1500, env: { ORCH_FAKE_SCENARIO: 'hang', ORCH_FAKE_PIDFILE: pidFile } }, 'tree-agy'),
    );
    expect(r.timedOut).toBe(true);
    const pid = Number((await readFile(pidFile, 'utf8')).trim());
    await new Promise((res) => setTimeout(res, 300));
    expect(vivo(pid)).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('prompt com aspas no shim .cmd é recusado (U11): bad-input', async () => {
    const r = await agy.run(req('ok', { model: 'gemini-3.8-flash', effort: 'low', prompt: 'diga "oi"' }, 'shim-agy'));
    expect(r.error?.kind).toBe('bad-input');
  });

  it.skipIf(process.platform !== 'win32')('prompt com quebra de linha no shim .cmd é recusado (limite do cmd.exe): bad-input', async () => {
    // Prompt multilinha não passa pela linha de comando do cmd.exe. Por isso o plano B (prompt por arquivo) importa só com shim.
    const r = await agy.run(req('ok', { model: 'gemini-3.8-flash', effort: 'low', prompt: 'linha um\nlinha dois' }, 'shim-nl'));
    expect(r.error?.kind).toBe('bad-input');
  });

  it('binário inexistente → cli-missing', async () => {
    const p = criarProviderAgy(join(raiz, 'nao-existe-agy'));
    const r = await p.run(req('ok', { model: 'gemini-3.8-flash', effort: 'low' }, 'missing'));
    expect(r.error?.kind).toBe('cli-missing');
  });
});
