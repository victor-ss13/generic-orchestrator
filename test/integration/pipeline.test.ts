import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adquirirLock, liberarLock } from '../../src/core/locks.js';
import { lerPistas, liberarPista, ocuparPista } from '../../src/core/lanes.js';
import { executarRun, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { atualizarTarefa, lerEventos, lerTarefa, pastaTarefa } from '../../src/core/state.js';
import { caminhoParaRegra } from '../../src/providers/hardening.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import {
  criarAmbiente,
  devReport,
  editaProducao,
  editaTeste,
  git,
  PLANO_COM_MIGRATION,
  PLANO_SEM_MIGRATION,
  reviewReport,
  testReport,
  type Ambiente,
  type PassoRoteiro,
} from '../helpers/pipeline-env.js';

/**
 * M7a: o motor do pipeline de ponta a ponta com as CLIs FALSAS (test/fake-cli). Nenhuma chamada real a
 * claude/agy; tudo em workspaces e repositórios git temporários.
 */
let amb: Ambiente;

// Cada chamada às CLIs falsas é um processo node (e cmd no Windows): os cenários longos passam de 5 s.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

beforeAll(async () => {
  // Estes cenários exercitam outras regras do motor (rejeições repetidas com o mesmo relatório sintético, escalada, limite de
  // iterações): o quebra-loop do M10a (maxRepeatedFailure) fica desligado aqui e é testado em m10a.test.ts.
  amb = await criarAmbiente((ws) => {
    ws.limits = { maxRepeatedFailure: 0 };
  });
});
afterAll(async () => {
  await amb.destruir();
});
beforeEach(async () => {
  await amb.reset();
});

const deps = (extra: Partial<DepsPipeline> = {}): DepsPipeline => ({
  providers: amb.providers,
  esperar: async () => undefined,
  backoffMs: () => 0,
  intervaloEsperaMs: 1,
  ...extra,
});

const rodar = (descricao: string, opts: Partial<OpcoesRun> = {}, d: DepsPipeline = deps()) =>
  executarRun(amb.cfg, { descricao, ...opts }, d);

const planner = (plano = PLANO_SEM_MIGRATION): PassoRoteiro => ({ text: plano });
const dev = (lane: 'claude' | 'antigravity', marca = 'dev', extra: { migration?: string } = {}): PassoRoteiro => ({
  text: devReport('{{iter}}', extra),
  writes: editaProducao(amb.wt('app', lane), `${marca}-{{iter}}`),
});
const rev = (status: 'APPROVED' | 'REJECTED'): PassoRoteiro => ({ text: reviewReport('{{iter}}', status) });
const tst = (status: 'PASSED' | 'FAILED'): PassoRoteiro => ({ text: testReport('{{iter}}', status) });

/** Sequência "papel:iter" das chamadas feitas às CLIs falsas. */
const sequencia = async (): Promise<string[]> => (await amb.chamadas()).map((c) => `${c.papel}:${c.iter}`);

async function eventos(id: string) {
  return lerEventos(amb.cfg.stateDir, id);
}

describe('(a) aprovado de primeira', () => {
  it('Planner → Developer → Reviewer → Tester, done, artefatos e hardening', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('ajustar constante', { tier: 1 });

    expect(t.status).toBe('done');
    expect(t.route).toMatchObject({ tier: 1, provider: 'claude', model: 'claude-haiku-5-5', lane: 'claude', fallbackUsed: false });
    expect(await sequencia()).toEqual(['planner:1', 'developer:1', 'reviewer:1', 'tester:1']);

    const base = pastaTarefa(amb.cfg.stateDir, t.id);
    for (const f of ['plan.md', 'summary.md', 'classification.json', 'iter-01/dev-report.md', 'iter-01/review-report.md', 'iter-01/test-report.md']) {
      expect(existsSync(join(base, f)), f).toBe(true);
    }
    for (const papel of ['planner', 'developer', 'reviewer', 'tester']) {
      expect(existsSync(join(base, 'iter-01', `handoff-${papel}.md`)), papel).toBe(true);
    }
    expect(await readFile(join(base, 'iter-01', 'review-report.md'), 'utf8')).toContain('REVIEW STATUS: APPROVED');

    // summary.md: relatórios, git diff --stat, migrations e uso
    const resumo = await readFile(join(base, 'summary.md'), 'utf8');
    expect(resumo).toContain('git diff --stat');
    expect(resumo).toContain('src/a.ts');
    expect(resumo).toContain('## Migrations');
    expect(resumo).toContain('Nenhuma migration');
    expect(resumo).toContain('DEV REPORT');
    expect(resumo).toMatch(/4 chamada\(s\)/);

    // O resultado fica na worktree da pista (D9: sem commit) e a pista volta a ficar livre.
    expect(await readFile(join(amb.wt('app', 'claude'), 'src', 'a.ts'), 'utf8')).toContain('dev-1');
    expect(git(amb.wt('app', 'claude'), 'log', '--oneline').trim().split('\n')).toHaveLength(1);
    expect((await lerPistas(amb.cfg)).lanes.claude.status).toBe('idle');

    // Nada do orquestrador dentro dos repositórios: só a edição do "agente" aparece no status.
    expect(git(amb.shared('app'), 'status', '--porcelain').trim()).toBe('');
    expect(git(amb.wt('lib', 'claude'), 'status', '--porcelain').trim()).toBe('');
  });

  it('papéis somente leitura: patch de segurança antes de cada chamada; plan + disallowedTools juntos; deny //c/', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('ajustar constante', { tier: 1 });

    // planner e reviewer: um patch cada (mesmo sem violação); developer e tester: nenhum.
    expect(t.safetyPatches).toHaveLength(2);
    const base = pastaTarefa(amb.cfg.stateDir, t.id);
    expect((await readdir(join(base, 'safety'))).sort()).toEqual(['iter-01-planner-01', 'iter-01-reviewer-01']);
    // O patch do Reviewer contém a edição feita pelo Developer (estado ANTES da chamada).
    const patch = await readFile(join(base, 'safety', 'iter-01-reviewer-01', 'app.patch'), 'utf8');
    expect(patch).toContain('dev-1');
    expect(existsSync(join(base, 'safety', 'iter-01-reviewer-01', 'RESTAURAR.md'))).toBe(true);

    const chamadas = await amb.chamadas();
    const porPapel = Object.fromEntries(chamadas.map((c) => [c.papel, c]));
    for (const papel of ['planner', 'reviewer']) {
      expect(porPapel[papel]?.mode, papel).toBe('plan');
      expect(porPapel[papel]?.disallowed, papel).toEqual(expect.arrayContaining(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']));
    }
    expect(porPapel.developer?.mode).toBe('acceptEdits');
    expect(porPapel.developer?.disallowed).toEqual(['PowerShell']); // só a ferramenta Bash executa comandos

    // deny na forma que funcionou no M6: //c/caminho/** (sufixo oposto e checkouts sem sufixo não autorizados)
    const settings = JSON.parse(await readFile(porPapel.reviewer!.settings!, 'utf8')) as { permissions: { deny: string[] } };
    for (const repo of ['app', 'lib'] as const) {
      const proibidos = [amb.wt(repo, 'antigravity'), amb.shared(repo)];
      for (const p of proibidos) expect(settings.permissions.deny).toContain(`Read(${caminhoParaRegra(p)}/**)`);
    }
    // as regras de CAMINHO (Read/Edit/Write) não negam a própria pista; as de Bash (`git diff/log --output`, pendência 25)
    // citam a worktree da própria pista de propósito
    const denyDeCaminho = settings.permissions.deny.filter((r) => /^(Read|Edit|Write)\(/.test(r));
    expect(denyDeCaminho.some((r) => r.includes('-claude'))).toBe(false); // a própria pista não é negada
    if (process.platform === 'win32') expect(denyDeCaminho.every((r) => /^(Read|Edit|Write)\(\/\/[a-z]\//.test(r))).toBe(true);
    expect(settings.permissions.deny.filter((r) => r.startsWith('Bash(')).every((r) => /--output:\*\)$/.test(r))).toBe(true);
  });
});

describe('(b) Reviewer rejeita 2x e depois aprova', () => {
  it('3 iterações, Developer recebe o REVIEW REPORT da iteração anterior', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [rev('REJECTED'), rev('REJECTED'), rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('ajustar constante', { tier: 1 });

    expect(t.status).toBe('done');
    expect(t.iteration).toBe(3);
    expect(await sequencia()).toEqual([
      'planner:1',
      'developer:1', 'reviewer:1',
      'developer:2', 'reviewer:2',
      'developer:3', 'reviewer:3', 'tester:3',
    ]);
    const h3 = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-03', 'handoff-developer.md'), 'utf8');
    expect(h3).toContain('REVIEW REPORT (ITER 2)');
    expect(h3).toContain('[F1][MAJOR]');
    expect((await eventos(t.id)).filter((e) => e.event === 'review_rejected')).toHaveLength(2);
    // Sem escalada: escalateAfterIteration = 3 (só depois da 3ª iteração falha).
    expect((await eventos(t.id)).some((e) => e.event === 'escalated')).toBe(false);
  });

  it('REVIEW STATUS ausente: 1 reprompt; resposta corrigida segue; continua ruim: needs_user bad_output', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [{ text: 'REVIEW REPORT (ITER 1)\nsem linha de status' }, rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const ok = await rodar('x', { tier: 1 });
    expect(ok.status).toBe('done');
    expect((await sequencia()).filter((s) => s.startsWith('reviewer'))).toEqual(['reviewer:1', 'reviewer:1']);
    const rp = await readFile(join(pastaTarefa(amb.cfg.stateDir, ok.id), 'iter-01', 'handoff-reviewer-reprompt-1.md'), 'utf8');
    expect(rp).toContain('Correção exigida');
    // um patch de segurança por chamada somente leitura, inclusive no reprompt
    expect(ok.safetyPatches).toHaveLength(3);

    await amb.reset();
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [{ text: 'nada de status aqui' }] });
    const ruim = await rodar('x', { tier: 1 });
    expect(ruim.status).toBe('needs_user');
    expect(ruim.motivo).toBe('bad_output');
  });

  it('APPROVED com finding BLOCKER é inconsistente: reprompt', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [{ text: 'REVIEW REPORT (ITER 1)\n[F1][BLOCKER] x.ts:1 — grave — corrigir\nREVIEW STATUS: APPROVED' }, rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('done');
    expect((await eventos(t.id)).some((e) => e.event === 'reprompt' && String(e.motivo).includes('inconsistente'))).toBe(true);
  });
});

describe('(c) Tester falha por produção → Developer → reinício no Reviewer', () => {
  it('mudança de produção do Developer invalida a aprovação: Reviewer roda de novo', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude', 'um'), dev('claude', 'dois')],
      reviewer: [rev('APPROVED')],
      tester: [tst('FAILED'), tst('PASSED')],
    });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('done');
    expect(await sequencia()).toEqual([
      'planner:1', 'developer:1', 'reviewer:1', 'tester:1',
      'developer:2', 'reviewer:2', 'tester:2',
    ]);
    const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-02', 'handoff-developer.md'), 'utf8');
    expect(h).toContain('TEST REPORT (ITER 1)');
    // O Reviewer da iteração 2 lê o DEV REPORT da própria iteração 2 (rótulo correto).
    const hr = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-02', 'handoff-reviewer.md'), 'utf8');
    expect(hr).toContain('DEV REPORT (ITER 2)');
  });

  it('se o Developer só mexe em teste, a aprovação anterior vale e o Reviewer é pulado', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude', 'um'), { text: devReport('{{iter}}'), writes: editaTeste(amb.wt('app', 'claude'), 't') }],
      reviewer: [rev('APPROVED')],
      tester: [tst('FAILED'), tst('PASSED')],
    });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('done');
    expect(await sequencia()).toEqual(['planner:1', 'developer:1', 'reviewer:1', 'tester:1', 'developer:2', 'tester:2']);
    // Sem Reviewer na iteração 2, o Tester vê o último REVIEW REPORT aprovado com a iteração certa (1).
    const ht = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-02', 'handoff-tester.md'), 'utf8');
    expect(ht).toContain('REVIEW REPORT (ITER 1)');
  });
});

describe('(d) estoura 5 iterações', () => {
  it('blocked: max_iterations; pista continua da tarefa; summary gravado; resume recusa', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED')] });
    const t = await rodar('x', { tier: 5 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('max_iterations');
    expect(t.iteration).toBe(5);
    const dev5 = (await sequencia()).filter((s) => s.startsWith('developer'));
    expect(dev5).toHaveLength(5);
    expect(existsSync(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'))).toBe(true);
    expect((await lerPistas(amb.cfg)).lanes.claude).toMatchObject({ status: 'busy', taskId: t.id });
    await expect(retomarTarefa(amb.cfg, t.id, deps())).rejects.toThrow(/max_iterations|esgotou/);
  });
});

describe('(e) violação de escopo', () => {
  it.each([
    ['claude', 1],
    ['antigravity', 3],
  ] as const)('Reviewer edita na pista %s (tier %i): needs_user scope_violation, patch salvo, nada desfeito', async (lane, tier) => {
    await amb.roteiro({
      planner: [planner()],
      developer: [{ text: devReport('{{iter}}'), writes: [...editaProducao(amb.wt('app', lane), 'dev'), { path: join(amb.wt('app', lane), 'src', 'novo.ts'), content: 'export const novo = 1;\n' }] }],
      reviewer: [{ text: reviewReport('{{iter}}', 'APPROVED'), writes: editaProducao(amb.wt('app', lane), 'INDEVIDO') }],
    });
    const t = await rodar('x', { tier });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('scope_violation');
    expect(t.stage).toBe('reviewer');

    // O orquestrador NÃO desfez a edição indevida.
    expect(await readFile(join(amb.wt('app', lane), 'src', 'a.ts'), 'utf8')).toContain('INDEVIDO');

    // Patch de segurança: estado ANTES da chamada do Reviewer (edição do Developer + arquivo novo).
    const patchDir = t.safetyPatches![t.safetyPatches!.length - 1]!;
    expect(patchDir).toContain(join('safety', 'iter-01-reviewer-01'));
    expect(await readFile(join(patchDir, 'app.patch'), 'utf8')).toContain("+export const a = 'dev';");
    expect(await readFile(join(patchDir, 'untracked', 'app', 'src', 'novo.ts'), 'utf8')).toContain('novo');
    const restaurar = await readFile(join(patchDir, 'RESTAURAR.md'), 'utf8');
    expect(restaurar).toContain('git apply --binary');

    // O caminho do patch e como restaurar aparecem no evento e no summary.
    const ev = (await eventos(t.id)).find((e) => e.event === 'task_finished');
    expect(String(ev?.detalhe)).toContain(patchDir);
    expect(String(ev?.detalhe)).toContain('RESTAURAR.md');
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('VIOLAÇÃO DE ESCOPO');
    expect(resumo).toContain('somente_leitura_editou');

    // A pista fica ocupada até o usuário decidir (lane release / resume).
    expect((await lerPistas(amb.cfg)).lanes[lane]).toMatchObject({ status: 'busy', taskId: t.id });
  });

  it('Planner que edita (agy, tier 2) também é violação', async () => {
    await amb.roteiro({ planner: [{ text: PLANO_SEM_MIGRATION, writes: editaProducao(amb.wt('app', 'antigravity'), 'plan-escreveu') }] });
    const t = await rodar('x', { tier: 2 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('scope_violation');
    expect(t.safetyPatches).toHaveLength(1);
  });

  it('Tester que altera produção é violação (sem patch: papel com escrita)', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [rev('APPROVED')],
      tester: [{ text: testReport('{{iter}}', 'PASSED'), writes: editaProducao(amb.wt('app', 'claude'), 'tester-mexeu') }],
    });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('scope_violation');
    const ev = (await eventos(t.id)).find((e) => e.event === 'scope_violation');
    expect(JSON.stringify(ev?.violacoes)).toContain('tester_producao');
  });
});

describe('(f) cota no tier 3: fallback para Claude Sonnet com o plano reaproveitado', () => {
  it('quota no Developer (agy) → Developer no Claude; Planner não repete; trabalho parcial fica na worktree antiga', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [
        { error: 'quota', writes: [{ path: join(amb.wt('app', 'antigravity'), 'src', 'parcial.ts'), content: 'parcial\n' }] },
        dev('claude'),
      ],
      reviewer: [rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x', { tier: 3 });

    expect(t.status).toBe('done');
    expect(t.route).toMatchObject({ provider: 'claude', model: 'claude-sonnet-5-5', lane: 'claude', fallbackUsed: true, tier: 3 });
    const chamadas = await amb.chamadas();
    expect(chamadas.map((c) => `${c.provedor}/${c.papel}`)).toEqual([
      'antigravity/planner',
      'antigravity/developer', // quota
      'claude/developer',
      'claude/reviewer',
      'claude/tester',
    ]);
    expect(chamadas[0]?.model).toBe('claude-sonnet-5-5-medium'); // tier 3 no agy
    expect(chamadas[2]?.model).toBe('claude-sonnet-5-5'); // fallback no Claude

    const ev = (await eventos(t.id)).find((e) => e.event === 'fallback_applied');
    expect(ev).toBeTruthy();
    expect(ev?.planoReaproveitado).toBe(true);
    const hd = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(hd).toContain('# PLANO');

    // O trabalho parcial não foi carregado: continua só na worktree do Antigravity, intocado.
    expect(existsSync(join(amb.wt('app', 'antigravity'), 'src', 'parcial.ts'))).toBe(true);
    expect(existsSync(join(amb.wt('app', 'claude'), 'src', 'parcial.ts'))).toBe(false);
    const pistas = await lerPistas(amb.cfg);
    expect(pistas.lanes.antigravity.status).toBe('idle');
    expect(pistas.lanes.claude.status).toBe('idle'); // done liberou
    expect(await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).toContain('Fallback de cota aplicado');
  });

  it('quota no Planner: o Planner roda de novo no Claude (não há plano para reaproveitar)', async () => {
    await amb.roteiro({ planner: [{ error: 'quota' }, planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 3 });
    expect(t.status).toBe('done');
    const chamadas = await amb.chamadas();
    expect(chamadas.slice(0, 2).map((c) => `${c.provedor}/${c.papel}`)).toEqual(['antigravity/planner', 'claude/planner']);
    expect((await eventos(t.id)).find((e) => e.event === 'fallback_applied')?.planoReaproveitado).toBe(false);
  });

  it('pista do Claude ocupada: tarefa estacionada em waiting_lane com motivo; resume conclui', async () => {
    await amb.roteiro({ planner: [planner()], developer: [{ error: 'quota' }, { error: 'quota' }, dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    expect((await ocuparPista(amb.cfg, 'claude', 'outra-tarefa')).ok).toBe(true);
    const t = await rodar('x', { tier: 3 });
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toMatch(/fallback de cota aguarda a pista claude.*outra-tarefa/);
    expect(t.pid).toBeNull();

    await liberarPista(amb.cfg, 'claude');
    const fim = await retomarTarefa(amb.cfg, t.id, deps());
    expect(fim.status).toBe('done');
    expect(fim.route?.fallbackUsed).toBe(true);
    expect((await sequencia()).filter((s) => s.startsWith('planner'))).toHaveLength(1);
  });

  it('quota fora do tier 3 (sem fallback): blocked quota', async () => {
    await amb.roteiro({ planner: [planner()], developer: [{ error: 'quota' }] });
    const t = await rodar('x', { tier: 4 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('quota');
  });
});

describe('(g) --authorize', () => {
  it('libera a pasta compartilhada só no handoff desta tarefa (e fora do deny)', async () => {
    await amb.roteiro({ planner: [planner()], developer: [{ text: devReport('{{iter}}') }], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 1, authorize: ['app'] });
    expect(t.status).toBe('done');
    const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(h).toContain(`Autorizações: app → ${amb.cfg.repos.app!.shared}: "autorizado pelo usuário na tarefa ${t.id}"`);
    expect(h).toContain('liberadas: app');
    expect(t.authorizations).toEqual(['app']);

    const chamadas = await amb.chamadas();
    const dev1 = chamadas.find((c) => c.papel === 'developer')!;
    const settings = JSON.parse(await readFile(dev1.settings!, 'utf8')) as { permissions: { deny: string[] } };
    expect(settings.permissions.deny).not.toContain(`Read(${caminhoParaRegra(amb.shared('app'))}/**)`); // liberada
    expect(settings.permissions.deny).toContain(`Read(${caminhoParaRegra(amb.shared('lib'))}/**)`); // lib continua negada

    // Outra tarefa, sem --authorize: o handoff volta a dizer "nenhuma" (a autorização não vaza entre tarefas).
    await amb.reset();
    await amb.roteiro({});
    const dry = await rodar('y', { tier: 1, dryRun: true });
    const h2 = await readFile(join(pastaTarefa(amb.cfg.stateDir, dry.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(h2).toContain('Autorizações: nenhuma');
    expect(h2).toContain('proibidas (sem autorização)');
  });

  it('alteração na pasta compartilhada autorizada não é violação; sem autorização a pasta nem é lida (D7)', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [{ text: devReport('{{iter}}'), writes: [{ path: join(amb.shared('app'), 'src', 'compartilhado.ts'), content: 'x\n' }] }],
      reviewer: [rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x', { tier: 1, authorize: ['app'] });
    expect(t.status).toBe('done');
  });

  it('repo desconhecido em --authorize/--repos/--tier é erro de uso', async () => {
    await expect(rodar('x', { authorize: ['nao-existe'] })).rejects.toThrow(/desconhecido/);
    await expect(rodar('x', { repos: ['nao-existe'] })).rejects.toThrow(/desconhecido/);
    await expect(rodar('x', { tier: 9 })).rejects.toThrow(/--tier/);
  });
});

describe('(h) escalada de esforço e de tier na mesma ferramenta', () => {
  it('Antigravity tier 3: esforço medium → high (iter 4) → tier 4 (iter 5); sempre na pista antigravity', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('antigravity')],
      reviewer: [rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x', { tier: 3 });
    expect(t.status).toBe('done');
    expect(t.iteration).toBe(5);
    const devs = (await amb.chamadas()).filter((c) => c.papel === 'developer');
    expect(devs.map((c) => c.model)).toEqual([
      'claude-sonnet-5-5-medium',
      'claude-sonnet-5-5-medium',
      'claude-sonnet-5-5-medium',
      'claude-sonnet-5-5-high',
      'gemini-4-hydrogen-medium',
    ]);
    expect((await amb.chamadas()).every((c) => c.provedor === 'antigravity')).toBe(true);
    const esc = (await eventos(t.id)).filter((e) => e.event === 'escalated');
    expect(esc.map((e) => e.iter)).toEqual([4, 5]);
    expect(esc[0]?.para).toMatchObject({ tier: 3, effort: 'high' });
    expect(esc[1]?.para).toMatchObject({ tier: 4, model: 'gemini-4-hydrogen' });
    expect(await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).toContain('Escalada na iteração 4');
  });

  it('Claude tier 1: haiku → sonnet (tier 5) → opus (tier 7), sem trocar de ferramenta', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('done');
    const devs = (await amb.chamadas()).filter((c) => c.papel === 'developer');
    expect(devs.map((c) => c.model)).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
  });

  it('no topo da escada (tier 7) não há degrau acima: registra escalation_unavailable e segue', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('REJECTED'), rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 7 });
    expect(t.status).toBe('done');
    expect((await eventos(t.id)).filter((e) => e.event === 'escalation_unavailable')).toHaveLength(2);
    expect((await amb.chamadas()).every((c) => c.model === 'claude-opus-5-5')).toBe(true);
  });
});

describe('(i) resume retoma do estágio salvo', () => {
  it('interrupção (Ctrl+C) durante o Reviewer: needs_user interrupted; resume continua no Reviewer sem refazer o Developer', async () => {
    await amb.roteiro({
      planner: [planner()],
      developer: [dev('claude')],
      reviewer: [{ text: reviewReport('{{iter}}', 'APPROVED'), delayMs: 60_000 }, rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const ac = new AbortController();
    const rodando = rodar('x', { tier: 1 }, deps({ signal: ac.signal }));
    // espera o Reviewer começar e então "aperta Ctrl+C"
    for (let i = 0; i < 400; i++) {
      const lista = await readdir(join(amb.cfg.stateDir, 'runs')).catch(() => [] as string[]);
      const id = lista[0];
      if (id && (await eventos(id)).some((e) => e.event === 'role_started' && e.role === 'reviewer')) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    ac.abort();
    const t = await rodando;
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('interrupted');
    expect(t.stage).toBe('reviewer');
    expect(t.iteration).toBe(1);

    const fim = await retomarTarefa(amb.cfg, t.id, deps());
    expect(fim.status).toBe('done');
    const seq = await sequencia();
    expect(seq.filter((s) => s.startsWith('planner'))).toHaveLength(1);
    expect(seq.filter((s) => s.startsWith('developer'))).toHaveLength(1);
    expect(seq.filter((s) => s.startsWith('reviewer'))).toHaveLength(2); // a interrompida + a retomada
    expect((await eventos(t.id)).some((e) => e.event === 'resumed')).toBe(true);
  }, 30_000);

  it('crash (processo morto no meio do estágio): recuperação marca interrupted e resume segue do estágio salvo', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('REJECTED'), rev('APPROVED')], tester: [tst('PASSED')] });
    // Executa até o fim da iteração 1 do Reviewer, depois simula um crash com tarefa "ativa" e pid morto.
    const t0 = await rodar('x', { tier: 1 });
    expect(t0.status).toBe('done'); // reviewer iter1 rejeita, iter2 aprova: terminou
    // Reabre como se tivesse caído no Developer da iteração 2:
    await atualizarTarefa(amb.cfg.stateDir, t0.id, { status: 'developing', pid: 2_000_000_000, stage: 'developer', iteration: 2, motivo: null });
    await ocuparPista(amb.cfg, 'claude', t0.id, { permitirWorktreeSuja: true });
    const fim = await retomarTarefa(amb.cfg, t0.id, deps());
    const evs = await eventos(t0.id);
    expect(evs.some((e) => e.event === 'recovered_interrupted')).toBe(true);
    expect(evs.some((e) => e.event === 'resumed')).toBe(true);
    expect(fim.status).toBe('done');
  });

  it('resume recusa tarefa concluída ou inexistente', async () => {
    await amb.roteiro({ planner: [planner()], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('x', { tier: 1 });
    await expect(retomarTarefa(amb.cfg, t.id, deps())).rejects.toThrow(/já terminou/);
    await expect(retomarTarefa(amb.cfg, 'nao-existe', deps())).rejects.toThrow(/não encontrada/);
  });
});

describe('(j) --dry-run', () => {
  it('não chama nenhuma CLI (nem o classificador), grava os handoffs de cada papel, não ocupa pista', async () => {
    const proibido = {
      id: 'claude' as const,
      run: () => {
        throw new Error('CLI chamada em dry-run');
      },
    };
    const t = await executarRun(
      amb.cfg,
      { descricao: 'ajustar constante', dryRun: true, tier: 4 },
      deps({ providers: { claude: proibido, antigravity: { ...proibido, id: 'antigravity' as never } } }),
    );
    expect(t.status).toBe('done');
    expect(t.motivo).toBe('dry_run');
    expect(t.route).toMatchObject({ tier: 4, lane: 'antigravity' });
    for (const papel of ['planner', 'developer', 'reviewer', 'tester']) {
      const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', `handoff-${papel}.md`), 'utf8');
      expect(h).toContain(`# HANDOFF — ${papel.toUpperCase()} (ITER 1)`);
      expect(h).toContain('Pastas permitidas');
    }
    expect(await amb.chamadas()).toEqual([]);
    expect((await lerPistas(amb.cfg)).lanes.antigravity.status).toBe('idle');
    expect(git(amb.wt('app', 'antigravity'), 'status', '--porcelain').trim()).toBe('');
  });

  it('sem --tier usa o tier padrão da config, sem chamar o classificador', async () => {
    await amb.roteiro({ classifier: [{ structured: { tier: 1, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'x' } }] });
    const t = await rodar('x', { dryRun: true });
    expect(t.route?.tier).toBe(amb.cfg.routing.defaultTier);
    expect(await amb.chamadas()).toEqual([]);
  });
});

describe('(k) --repos sobrescreve a classificação', () => {
  const classificador = { structured: { tier: 1, repos: ['lib'], needsSchemaChange: false, crossRepo: false, rationale: 'x' } };

  it('sem --repos vale a classificação; com --repos vale o usuário (e a classificação fica registrada)', async () => {
    await amb.roteiro({ classifier: [classificador], planner: [planner()], developer: [{ text: devReport('{{iter}}') }], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const a = await rodar('x');
    expect(a.repos).toEqual(['lib']);
    expect(a.reposOrigem).toBe('classificacao');
    const ha = await readFile(join(pastaTarefa(amb.cfg.stateDir, a.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(ha).toContain(amb.wt('lib', 'claude'));
    expect(ha).not.toContain(`  - ${amb.wt('app', 'claude')}`);

    await amb.reset();
    await amb.roteiro({ classifier: [classificador], planner: [planner()], developer: [{ text: devReport('{{iter}}') }], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const b = await rodar('x', { repos: ['app'] });
    expect(b.repos).toEqual(['app']);
    expect(b.reposOrigem).toBe('usuario');
    const hb = await readFile(join(pastaTarefa(amb.cfg.stateDir, b.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(hb).toContain(`  - ${amb.wt('app', 'claude')}`);
    expect(hb).not.toContain(`  - ${amb.wt('lib', 'claude')}`);
    const c = JSON.parse(await readFile(join(pastaTarefa(amb.cfg.stateDir, b.id), 'classification.json'), 'utf8')) as { repos: string[] };
    expect(c.repos).toEqual(['lib']); // a classificação original continua gravada
  });
});

describe('(l) lock de migrations decidido pelo PLANO', () => {
  const classif = (needsSchemaChange: boolean, tier = 1) => ({
    structured: { tier, repos: ['app'], needsSchemaChange, crossRepo: false, rationale: 'x' },
  });

  it('falso positivo da classificação (needsSchemaChange) mas plano sem migration: nenhum lock', async () => {
    await amb.roteiro({ classifier: [classif(true, 4)], planner: [planner(PLANO_SEM_MIGRATION)], developer: [dev('antigravity')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const t = await rodar('x');
    expect(t.status).toBe('done');
    expect((t.classification as { needsSchemaChange: boolean }).needsSchemaChange).toBe(true);
    expect(t.locksNecessarios).toEqual([]);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_ready')).toMatchObject({ migration: false, locks: [] });
    expect(existsSync(join(amb.cfg.stateDir, 'locks', 'migrations_app.lock'))).toBe(false);
  });

  it('classificação diz que NÃO há schema, mas o plano tem migration: lock adquirido (e liberado no fim)', async () => {
    await amb.roteiro({
      classifier: [classif(false)],
      planner: [planner(PLANO_COM_MIGRATION)],
      developer: [{ text: devReport('{{iter}}', { migration: '20261109_AddCampoX' }), writes: editaProducao(amb.wt('app', 'claude'), 'm') }],
      reviewer: [rev('APPROVED')],
      tester: [tst('PASSED')],
    });
    const t = await rodar('x');
    expect(t.status).toBe('done');
    expect(t.locksNecessarios).toEqual(['migrations:app']);
    expect((await eventos(t.id)).find((e) => e.event === 'plan_ready')).toMatchObject({ migration: true, locks: ['migrations:app'] });
    expect(existsSync(join(amb.cfg.stateDir, 'locks', 'migrations_app.lock'))).toBe(false); // liberado ao terminar
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('20261109_AddCampoX');
  });

  it('lock tomado por outra tarefa: waiting_lock (estacionada) com motivo; liberado o lock, resume conclui no Developer', async () => {
    await amb.roteiro({ planner: [planner(PLANO_COM_MIGRATION)], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    const dono = await adquirirLock(amb.cfg.stateDir, 'migrations:app', { taskId: 'tarefa-dona' });
    expect(dono.ok).toBe(true);

    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('waiting_lock');
    expect(t.motivo).toMatch(/migrations:app.*tarefa-dona/);
    expect(t.stage).toBe('developer');
    expect(t.pid).toBeNull();
    expect(await sequencia()).toEqual(['planner:1']); // o Developer não rodou
    // a pista continua da tarefa, e o plano está salvo
    expect((await lerPistas(amb.cfg)).lanes.claude).toMatchObject({ status: 'busy', taskId: t.id });
    expect(existsSync(join(pastaTarefa(amb.cfg.stateDir, t.id), 'plan.md'))).toBe(true);
    // estacionada não é "interrompida"
    expect((await retomarTarefaStatus(t.id)).status).toBe('waiting_lock');

    await liberarLock(amb.cfg.stateDir, 'migrations:app');
    const fim = await retomarTarefa(amb.cfg, t.id, deps());
    expect(fim.status).toBe('done');
    expect((await sequencia()).filter((s) => s.startsWith('planner'))).toHaveLength(1);
  });

  it('--wait: o processo espera o lock e segue sozinho', async () => {
    await amb.roteiro({ planner: [planner(PLANO_COM_MIGRATION)], developer: [dev('claude')], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    await adquirirLock(amb.cfg.stateDir, 'migrations:app', { taskId: 'tarefa-dona' });
    let esperas = 0;
    const t = await rodar('x', { tier: 1, wait: true }, deps({
      esperar: async () => {
        esperas++;
        await liberarLock(amb.cfg.stateDir, 'migrations:app'); // a outra tarefa terminou
      },
    }));
    expect(t.status).toBe('done');
    expect(esperas).toBeGreaterThan(0);
    expect((await eventos(t.id)).some((e) => e.event === 'waiting_lock')).toBe(true);
  });

  it('--wait na pista: espera a pista ocupada por outra tarefa e depois executa', async () => {
    await amb.roteiro({ planner: [planner()], developer: [{ text: devReport('{{iter}}') }], reviewer: [rev('APPROVED')], tester: [tst('PASSED')] });
    await ocuparPista(amb.cfg, 'claude', 'outra');
    const t = await rodar('x', { tier: 1, wait: true }, deps({ esperar: async () => void (await liberarPista(amb.cfg, 'claude')) }));
    expect(t.status).toBe('done');
    expect((await eventos(t.id)).some((e) => e.event === 'waiting_lane')).toBe(true);
  });

  it('pista ocupada sem --wait: waiting_lane com motivo, nenhuma CLI chamada', async () => {
    await amb.roteiro({});
    await ocuparPista(amb.cfg, 'claude', 'outra');
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toMatch(/pista claude ocupada pela tarefa outra/);
    expect(await amb.chamadas()).toEqual([]);
  });

  it('worktree suja não aceita tarefa nova (D10)', async () => {
    await amb.roteiro({});
    await writeFile(join(amb.wt('app', 'claude'), 'sujeira.txt'), 'x');
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('waiting_lane');
    expect(t.motivo).toMatch(/não está limpa/);
  });
});

async function retomarTarefaStatus(id: string) {
  const { recuperarInterrompidas } = await import('../../src/core/recovery.js');
  await recuperarInterrompidas(amb.cfg);
  return (await lerTarefa(amb.cfg.stateDir, id))!;
}

describe('erros de CLI', () => {
  it('auth → needs_user auth; rate-limit → waiting_lane (cooldown); saída malformada → retentativa e depois needs_user', async () => {
    await amb.roteiro({ planner: [{ error: 'auth' }] });
    expect((await rodar('x', { tier: 1 })).motivo).toBe('auth');

    await amb.reset();
    await amb.roteiro({ planner: [{ error: 'rate-limit' }] });
    const rl = await rodar('x', { tier: 1 });
    // M9: rate-limit é temporário: a pista entra em cooldown e a tarefa espera, em vez de bloquear
    expect(rl.status).toBe('waiting_lane');
    expect(rl.motivo).toMatch(/^rate-limit: pista claude em cooldown até/);

    await amb.reset();
    await amb.roteiro({ planner: [{ error: 'malformado' }] });
    const mal = await rodar('x', { tier: 1 });
    expect(mal.status).toBe('needs_user');
    expect(mal.motivo).toBe('bad_output');
    expect((await amb.chamadas()).length).toBe(2); // 1 + retries.badOutput
  });

  it('overloaded: retentativas com backoff antes de bloquear', async () => {
    await amb.roteiro({ planner: [{ error: 'overloaded' }] });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('blocked');
    expect(t.motivo).toBe('overloaded');
    expect((await amb.chamadas()).length).toBe(1 + amb.cfg.retries.overloaded);
  });

  it('PLANO incompleto: reprompt, e continua incompleto → needs_user', async () => {
    await amb.roteiro({ planner: [{ text: '# PLANO — x\n## 1. Contexto\nso isso' }] });
    const t = await rodar('x', { tier: 1 });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('bad_output');
    expect((await sequencia()).filter((s) => s.startsWith('planner'))).toHaveLength(2);
  });
});
