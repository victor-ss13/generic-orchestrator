import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { definirCooldown, lerPistas } from '../../src/core/lanes.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun, mensagemFinal, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { adicionarNaFila, Scheduler } from '../../src/core/scheduler.js';
import { lerEventos, lerTarefa } from '../../src/core/state.js';
import { linhasLaneStatus, linhasStatus } from '../../src/core/visao.js';
import { criarProviderAgy } from '../../src/providers/agy.js';
import {
  criarAmbiente,
  devReport,
  git,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/**
 * M9: cota, rate-limit, retries, cooldown, fallback e mensagens de auth/cli-missing.
 * Só CLIs falsas e RELÓGIO INJETÁVEL (nenhuma espera real de cooldown ou backoff).
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let amb: Ambiente;
let amb2: Ambiente; // config diferente: padrão de cota novo, teto de tentativas 2, mensagem de auth própria

const clock = { t: new Date(2026, 10, 10, 10, 0, 0, 0).getTime() };
const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
let esperas: number[] = [];

beforeAll(async () => {
  amb = await criarAmbiente();
  amb2 = await criarAmbiente((ws) => {
    ws.errorPatterns = { antigravity: { quota: ['ZZ-COTA-XYZ'] } };
    ws.retries = { maxAttemptsPerCall: 2 };
    ws.messages = { auth: { claude: 'MENSAGEM PROPRIA: faça login (tarefa {id})' } };
  });
});
afterAll(async () => {
  await amb.destruir();
  await amb2.destruir();
});
beforeEach(async () => {
  clock.t = new Date(2026, 10, 10, 10, 0, 0, 0).getTime();
  esperas = [];
  await amb.reset();
  await amb2.reset();
});

const deps = (a: Ambiente = amb, extra: Partial<DepsPipeline> = {}): DepsPipeline => ({
  providers: a.providers,
  esperar: async (ms) => void esperas.push(ms),
  agora: () => clock.t,
  aleatorio: () => 0.5,
  intervaloEsperaMs: 1,
  ...extra,
});
const rodar = (descricao: string, opts: Partial<OpcoesRun> = {}, a: Ambiente = amb, d: DepsPipeline = deps(a)) =>
  executarRun(a.cfg, { descricao, ...opts }, d);

const plano: PassoRoteiro = { text: PLANO_SEM_MIGRATION };
const dev = (extra: Partial<PassoRoteiro> = {}): PassoRoteiro => ({ text: devReport('{{iter}}'), ...extra });
const rev: PassoRoteiro = { text: reviewReport('{{iter}}', 'APPROVED') };
const tst: PassoRoteiro = { text: testReport('{{iter}}', 'PASSED') };
const aprova = { planner: [plano], reviewer: [rev], tester: [tst] };

const get = async (a: Ambiente, id: string) => (await lerTarefa(a.cfg.stateDir, id))!;
const evs = async (a: Ambiente, id: string) => lerEventos(a.cfg.stateDir, id);
const chamadas = async (a: Ambiente, papel?: string) => (await a.chamadas()).filter((c) => !papel || c.papel === papel);

async function esperarAte(cond: () => Promise<boolean> | boolean, ms = 60_000): Promise<void> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('esperarAte: tempo esgotado');
}

/** Schedulers criados no teste: encerrados em afterEach, mesmo se o teste falhar antes do shutdown (isolamento, pendência 30). */
const schedulersAtivos: Scheduler[] = [];
const novoScheduler = (a: Ambiente = amb) => {
  const s = new Scheduler({ cfg: a.cfg, deps: deps(a), intervaloMs: 20 });
  schedulersAtivos.push(s);
  return s;
};
afterEach(async () => {
  // Um scheduler vivo de um teste que falhou continuaria operando locks quando o `reset` do próximo teste apaga a pasta de
  // estado (ENOENT em `link`/`open`): espera cada um terminar ANTES da limpeza.
  await Promise.allSettled(schedulersAtivos.splice(0).map((s) => s.shutdown()));
});

describe('(a) fallback do tier 4 completo', () => {
  it('quota no meio do pipeline: cooldown da pista de origem pelo resetAt, Claude Sonnet com o plano reaproveitado, evento e summary', async () => {
    await amb.roteiro({
      ...aprova,
      developer: [
        {
          error: 'quota',
          errorText: 'RESOURCE_EXHAUSTED: quota exceeded; retry after 7200 seconds',
          writes: [{ path: join(amb.wt('app', 'antigravity'), 'src', 'parcial.ts'), content: 'trabalho parcial\n' }],
        },
        dev(),
      ],
    });
    const t = await rodar('x', { tier: 4 });
    expect(t.status).toBe('done');
    expect(t.route).toMatchObject({ provider: 'claude', model: 'claude-sonnet-5-5', lane: 'claude', fallbackUsed: true });
    expect((await chamadas(amb)).map((c) => `${c.provedor}/${c.papel}`)).toEqual([
      'antigravity/planner',
      'antigravity/developer',
      'claude/developer',
      'claude/reviewer',
      'claude/tester',
    ]);

    // cooldown da pista de origem: horário extraído da mensagem (2 h), persistido em lanes.json
    const pistas = await lerPistas(amb.cfg);
    expect(pistas.lanes.antigravity.cooldownUntil).toBe(iso(clock.t + 120 * MIN));
    expect(pistas.lanes.antigravity.cooldownMotivo).toMatch(/quota.*reset/);
    expect(pistas.lanes.antigravity.status).toBe('idle');
    const cool = (await evs(amb, t.id)).find((e) => e.event === 'cooldown_started');
    expect(cool).toMatchObject({ lane: 'antigravity', tipo: 'quota', origem: 'resetAt' });

    const fb = (await evs(amb, t.id)).find((e) => e.event === 'fallback_applied');
    expect(fb).toMatchObject({ planoReaproveitado: true });
    expect(readFileSync(join(amb.cfg.stateDir, 'runs', t.id, 'summary.md'), 'utf8')).toContain('Fallback de cota aplicado');

    // O trabalho parcial NÃO foi descartado nem movido: continua na worktree de origem.
    expect(existsSync(join(amb.wt('app', 'antigravity'), 'src', 'parcial.ts'))).toBe(true);
    expect(git(amb.wt('app', 'antigravity'), 'status', '--porcelain')).toContain('parcial.ts');
    expect(existsSync(join(amb.wt('app', 'claude'), 'src', 'parcial.ts'))).toBe(false);
  });
});

describe('(b) quota em outro tier: blocked quota + cooldown; resume só depois do cooldown', () => {
  it('tier 3: blocked quota, pista em cooldown (padrão 60 min); resume durante o cooldown não chama a CLI', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'quota' }, dev()] });
    const t = await rodar('x', { tier: 3 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('quota');
    const ate = clock.t + 60 * MIN;
    expect((await lerPistas(amb.cfg)).lanes.antigravity.cooldownUntil).toBe(iso(ate));
    expect(t.detalhe).toContain(iso(ate));
    expect(t.detalhe).toMatch(/não tem fallback automático/);
    expect((await evs(amb, t.id)).find((e) => e.event === 'cooldown_started')).toMatchObject({ origem: 'padrao' });
    expect(mensagemFinal(t, amb.cfg).join('\n')).toContain(iso(ate));

    // retomar durante o cooldown: nunca tenta; a tarefa espera (waiting_lane)
    const antes = (await chamadas(amb)).length;
    const r1 = await retomarTarefa(amb.cfg, t.id, deps());
    expect(r1.status).toBe('waiting_lane');
    expect(r1.motivo).toContain('em cooldown até');
    expect((await chamadas(amb)).length).toBe(antes);

    // depois do cooldown, retoma do estágio salvo e conclui
    clock.t += 61 * MIN;
    const r2 = await retomarTarefa(amb.cfg, t.id, deps());
    expect(r2.status).toBe('done');
    expect((await chamadas(amb, 'planner')).length).toBe(1);
  });
});

describe('(c)(d) cooldown no scheduler', () => {
  it('(c) expira sozinho e o scheduler despacha sem reinício', async () => {
    await amb.roteiro({ ...aprova, developer: [dev()] });
    await definirCooldown(amb.cfg, 'claude', new Date(clock.t + 30 * MIN), 'teste');
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const sch = novoScheduler();
    const fim = sch.executar();
    await esperarAte(async () => (await get(amb, a.id)).status === 'waiting_lane');
    expect((await get(amb, a.id)).motivo).toContain('em cooldown até');
    await new Promise((r) => setTimeout(r, 150));
    expect((await chamadas(amb)).length).toBe(0);
    clock.t += 31 * MIN; // o tempo passa; o MESMO scheduler continua rodando
    await esperarAte(async () => (await get(amb, a.id)).status === 'done');
    await sch.shutdown();
    await fim;
  });

  it('(d) o cooldown persiste após reinício do scheduler', async () => {
    await amb.roteiro({ ...aprova, developer: [dev()] });
    await definirCooldown(amb.cfg, 'claude', new Date(clock.t + 30 * MIN), 'teste');
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const s1 = novoScheduler();
    const f1 = s1.executar();
    await esperarAte(async () => (await get(amb, a.id)).status === 'waiting_lane');
    await s1.shutdown();
    await f1;
    // o estado está em disco
    const disco = JSON.parse(readFileSync(join(amb.cfg.stateDir, 'lanes.json'), 'utf8')) as { lanes: { claude: { cooldownUntil: string } } };
    expect(disco.lanes.claude.cooldownUntil).toBe(iso(clock.t + 30 * MIN));

    const s2 = novoScheduler(); // "reinício"
    const f2 = s2.executar();
    await new Promise((r) => setTimeout(r, 200));
    expect((await get(amb, a.id)).status).toBe('waiting_lane');
    expect((await chamadas(amb)).length).toBe(0);
    clock.t += 31 * MIN;
    await esperarAte(async () => (await get(amb, a.id)).status === 'done');
    await s2.shutdown();
    await f2;
  });
});

describe('(e) rate-limit na pista do Claude', () => {
  it('gera cooldown (horário da mensagem), a tarefa espera, a outra também; tudo segue quando expira', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'rate-limit' }, dev()] });
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 2 });
    const b = await adicionarNaFila(amb.cfg, { descricao: 'B', tier: 2 });
    const sch = novoScheduler();
    const fim = sch.executar();
    await esperarAte(async () => {
      const t = await get(amb, a.id);
      return t.status === 'waiting_lane' && (t.motivo ?? '').startsWith('rate-limit');
    });

    // "resets 3pm" (hora local) vira o fim do cooldown
    const tres = new Date(2026, 10, 10, 15, 0, 0, 0).getTime();
    expect((await lerPistas(amb.cfg)).lanes.claude.cooldownUntil).toBe(iso(tres));
    expect((await evs(amb, a.id)).find((e) => e.event === 'cooldown_started')).toMatchObject({ tipo: 'rate-limit', origem: 'resetAt' });
    expect((await get(amb, b.id)).status).toBe('waiting_lane'); // a pista é da A (em cooldown)
    await new Promise((r) => setTimeout(r, 150));
    expect((await chamadas(amb, 'developer')).length).toBe(1); // ninguém tenta durante o cooldown

    clock.t = tres + MIN;
    await esperarAte(async () => (await get(amb, a.id)).status === 'done' && (await get(amb, b.id)).status === 'done');
    expect((await chamadas(amb, 'developer')).length).toBe(3); // A: falha + sucesso; B: sucesso
    await sch.shutdown();
    await fim;
  });
});

describe('(f)(g) retries e backoff com relógio injetável', () => {
  it('(f) overloaded: 3 retentativas com backoff exponencial e jitter, depois blocked (sem cooldown)', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'overloaded' }] });
    const t = await rodar('x', { tier: 3 }, amb, deps(amb));
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('overloaded');
    expect((await chamadas(amb, 'developer')).length).toBe(1 + amb.cfg.retries.overloaded);
    expect(esperas).toEqual([750, 1500, 3000]); // 1000·2^(n-1) · (0,5 + 0,5·0,5)
    expect((await evs(amb, t.id)).filter((e) => e.event === 'backoff').map((e) => e.esperaMs)).toEqual([750, 1500, 3000]);
    expect((await lerPistas(amb.cfg)).lanes.antigravity.cooldownUntil).toBeNull();
  });

  it('(g) timeout: 1 retentativa e depois blocked', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'timeout' }] });
    const t = await rodar('x', { tier: 3 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('timeout');
    expect((await chamadas(amb, 'developer')).length).toBe(1 + amb.cfg.retries.timeout);
    expect(esperas).toEqual([]); // timeout não tem backoff
  });

  it('nunca tenta durante o cooldown, nem em retentativa: o cooldown surgiu no backoff, a próxima chamada não acontece', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'overloaded' }] });
    const t = await rodar('x', { tier: 3 }, amb, deps(amb, {
      esperar: async () => {
        await definirCooldown(amb.cfg, 'antigravity', new Date(clock.t + 10 * MIN), 'externo');
      },
    }));
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toContain('em cooldown até');
    expect((await chamadas(amb, 'developer')).length).toBe(1);
  });

  it('teto global de tentativas por chamada (retries.maxAttemptsPerCall): sem laço', async () => {
    await amb2.roteiro({ ...aprova, developer: [{ error: 'overloaded' }] });
    const t = await rodar('x', { tier: 3 }, amb2);
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('max_attempts');
    expect((await chamadas(amb2, 'developer')).length).toBe(2);
  });
});

describe('(h) auth e cli-missing', () => {
  it('auth: needs_user com instruções em português, sem retry', async () => {
    await amb.roteiro({ planner: [{ error: 'auth' }] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('auth');
    expect(t.detalhe).toContain('Claude Code não está autenticado');
    expect(t.detalhe).toContain('rode "claude"');
    expect(t.detalhe).toContain(`orchestra resume ${t.id}`);
    expect((await chamadas(amb)).length).toBe(1);
    expect(mensagemFinal(t, amb.cfg).join('\n')).toContain('rode "claude"');

    await amb.reset();
    await amb.roteiro({ planner: [{ error: 'auth' }] });
    const g = await rodar('x', { tier: 3 });
    expect(g.detalhe).toContain('rode "agy"');
    expect((await chamadas(amb)).length).toBe(1);
  });

  it('cli-missing: needs_user dizendo qual CLI instalar/ajustar, sem tentativa de chamada', async () => {
    const semAgy = { ...amb.providers, antigravity: criarProviderAgy(join(amb.raiz, 'nao-existe-agy')) };
    const t = await rodar('x', { tier: 3 }, amb, deps(amb, { providers: semAgy }));
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('cli_missing');
    expect(t.detalhe).toContain('Antigravity (agy) não foi encontrada');
    expect(t.detalhe).toContain('bins.agy');
    expect(t.detalhe).toContain(`orchestra resume ${t.id}`);
    expect(await amb.chamadas()).toEqual([]);
    expect((await evs(amb, t.id)).filter((e) => e.event === 'retry')).toEqual([]);
  });

  it('a mensagem é configurável', async () => {
    await amb2.roteiro({ planner: [{ error: 'auth' }] });
    const t = await rodar('x', { tier: 2 }, amb2);
    expect(t.detalhe).toBe(`MENSAGEM PROPRIA: faça login (tarefa ${t.id})`);
  });
});

describe('(i) padrão de quota novo só na config', () => {
  const passo: PassoRoteiro = { error: 'custom', errorText: 'falha ZZ-COTA-XYZ no servidor' };

  it('sem o padrão a mensagem é desconhecida (failed); com o padrão na config vira quota (blocked + cooldown)', async () => {
    await amb.roteiro({ ...aprova, developer: [passo] });
    const sem = await rodar('x', { tier: 3 });
    expect(sem.status).toBe('failed');
    expect(sem.motivo).toBe('unknown_error');
    expect((await lerPistas(amb.cfg)).lanes.antigravity.cooldownUntil).toBeNull();

    await amb2.roteiro({ ...aprova, developer: [passo] });
    const com = await rodar('x', { tier: 3 }, amb2);
    expect(com.status).toBe('blocked');
    expect(com.motivo).toBe('quota');
    expect((await lerPistas(amb2.cfg)).lanes.antigravity.cooldownUntil).toBe(iso(clock.t + 60 * MIN));
  });
});

describe('(j) as duas pistas em cooldown', () => {
  it('quota no tier 4 com a pista do Claude em cooldown: blocked com mensagem clara e horário estimado', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'quota' }] });
    await definirCooldown(amb.cfg, 'claude', new Date(clock.t + 40 * MIN), 'rate-limit: teste');
    const t = await rodar('x', { tier: 4 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('quota');
    expect(t.detalhe).toContain('também está em cooldown');
    expect(t.detalhe).toContain(iso(clock.t + 60 * MIN)); // antigravity
    expect(t.detalhe).toContain(iso(clock.t + 40 * MIN)); // claude
    expect(t.detalhe).toMatch(new RegExp(`Previsão para tentar de novo: ${iso(clock.t + 40 * MIN)} \\(em 40 min\\)`)); // a que volta primeiro
    expect((await evs(amb, t.id)).some((e) => e.event === 'fallback_applied')).toBe(false);
    expect((await chamadas(amb)).filter((c) => c.provedor === 'claude')).toEqual([]);
  });

  it('só a pista do Claude ocupada por outra tarefa (sem cooldown): waiting_lane, não blocked', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'quota' }, dev()] });
    const { ocuparPista } = await import('../../src/core/lanes.js');
    await ocuparPista(amb.cfg, 'claude', 'outra');
    const t = await rodar('x', { tier: 4 });
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toMatch(/fallback de cota aguarda a pista claude.*outra/);
  });
});

describe('(k) status e lane status mostram cooldown e tempo restante', () => {
  it('horário de término, tempo restante e o motivo', async () => {
    await definirCooldown(amb.cfg, 'antigravity', new Date(clock.t + 90 * MIN), 'quota: horário de reset da mensagem');
    await definirCooldown(amb.cfg, 'claude', new Date(clock.t + 12 * MIN), 'rate-limit: padrão de 60 min');
    const status = (await linhasStatus(amb.cfg, clock.t)).join('\n');
    expect(status).toMatch(/antigravity\s+livre, cooldown até 2026-11-10T\S+ \(restam 1 h 30 min; quota: horário de reset da mensagem\)/);
    expect(status).toMatch(/claude\s+livre, cooldown até \S+ \(restam 12 min; rate-limit/);
    const lane = (await linhasLaneStatus(amb.cfg, 'antigravity', clock.t)).join('\n');
    expect(lane).toContain(`cooldown até ${iso(clock.t + 90 * MIN)} (restam 1 h 30 min`);

    clock.t += 13 * MIN; // o do Claude expirou
    expect((await linhasStatus(amb.cfg, clock.t)).join('\n')).toMatch(/claude\s+livre\n/);
  });
});

describe('fallback retomado pelo scheduler sem esperar o cooldown da pista de origem', () => {
  it('quota no tier 4 com o Claude ocupado: espera; quando o Claude libera, o fallback roda (cooldown do agy segue valendo)', async () => {
    await amb.roteiro({ ...aprova, developer: [{ error: 'quota' }, dev()] });
    const { ocuparPista, liberarPista } = await import('../../src/core/lanes.js');
    await ocuparPista(amb.cfg, 'claude', 'outra');
    const a = await adicionarNaFila(amb.cfg, { descricao: 'A', tier: 4 });
    const sch = novoScheduler();
    const fim = sch.executar();
    await esperarAte(async () => {
      const t = await get(amb, a.id);
      return t.status === 'waiting_lane' && (t.motivo ?? '').includes('fallback de cota aguarda a pista claude');
    });
    expect((await lerPistas(amb.cfg)).lanes.antigravity.cooldownUntil).toBe(iso(clock.t + 60 * MIN));
    await liberarPista(amb.cfg, 'claude'); // o relógio NÃO andou: o cooldown do agy ainda vale
    await esperarAte(async () => (await get(amb, a.id)).status === 'done');
    expect((await get(amb, a.id)).route?.fallbackUsed).toBe(true);
    expect((await chamadas(amb, 'planner')).length).toBe(1);
    await sch.shutdown();
    await fim;
  });
});
