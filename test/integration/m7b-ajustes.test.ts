import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarRun, retomarTarefa } from '../../src/core/run.js';
import { lerEventos, pastaTarefa } from '../../src/core/state.js';
import { linhasStatus } from '../../src/core/visao.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { avaliarComandoBash, caminhoParaRegra, DIFF_EXATOS, LOG_EXATOS } from '../../src/providers/hardening.js';
import { resumirNegacoes } from '../../src/providers/claude.js';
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
 * Ajustes pós-M7b: allow-list de Bash por papel com caminho fixado, PowerShell bloqueado, seção "Comandos permitidos"
 * no handoff, registro das permission_denials, disjuntor de permissão e critérios de aceite estritos.
 * Só CLIs falsas; nenhuma chamada real.
 */
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;
const barras = (p: string): string => p.split('\\').join('/');

describe('resumirNegacoes (unidade)', () => {
  it('ausente ou vazio vira undefined', () => {
    expect(resumirNegacoes(undefined)).toBeUndefined();
    expect(resumirNegacoes([])).toBeUndefined();
  });
  it('Bash usa o comando; Read/Edit usam o caminho; formato estranho não quebra', () => {
    const r = resumirNegacoes([
      { tool_name: 'Bash', tool_use_id: 'x', tool_input: { command: 'dotnet build X.sln' } },
      { tool_name: 'Read', tool_input: { file_path: 'D:\\a\\b.cs' } },
      'lixo',
      { tool_name: 'Glob', tool_input: { foo: 1 } },
    ]);
    expect(r).toEqual([
      { tool: 'Bash', alvo: 'dotnet build X.sln' },
      { tool: 'Read', alvo: 'D:\\a\\b.cs' },
      { tool: 'desconhecida', alvo: 'null' },
      { tool: 'Glob', alvo: '{"foo":1}' },
    ]);
  });
  it('trunca alvos longos', () => {
    const r = resumirNegacoes([{ tool_name: 'Bash', tool_input: { command: 'x'.repeat(500) } }]);
    expect(r![0]!.alvo.length).toBeLessThanOrEqual(201);
    expect(r![0]!.alvo.endsWith('…')).toBe(true);
  });
});

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

/** Ambiente comum: repo `app` com solution configurada; `lib` sem. */
async function ambienteComSolution(extra?: (ws: Record<string, any>) => void): Promise<Ambiente> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return criarAmbiente((ws) => {
    (ws.repos as Record<string, Record<string, unknown>>).app!.solution = 'App.sln';
    extra?.(ws);
  });
}

function passos(amb: Ambiente) {
  const planner: PassoRoteiro = { text: PLANO_SEM_MIGRATION };
  const dev = (extra: Partial<PassoRoteiro> = {}): PassoRoteiro => ({
    text: devReport('{{iter}}'),
    writes: editaProducao(amb.wt('app', 'claude'), 'dev-{{iter}}'),
    ...extra,
  });
  const rev: PassoRoteiro = { text: reviewReport('{{iter}}', 'APPROVED') };
  const tst = (status: 'PASSED' | 'FAILED' = 'PASSED', extra: Partial<PassoRoteiro> = {}): PassoRoteiro => ({ text: testReport('{{iter}}', status), ...extra });
  return { planner, dev, rev, tst };
}

const depsDe = (amb: Ambiente): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });

describe('allow-list com caminho fixado, PowerShell bloqueado e handoff (CLIs falsas)', () => {
  let amb: Ambiente;
  beforeAll(async () => {
    amb = await ambienteComSolution();
  });
  afterAll(async () => {
    await amb.destruir();
  });
  beforeEach(async () => {
    await amb.reset();
  });

  it('settings por papel: allow exato com o caminho de cada worktree; deny intacto; PowerShell em --disallowedTools; handoff coerente', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst()] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect(t.status).toBe('done');

    const wtApp = barras(amb.wt('app', 'claude'));
    const wtLib = barras(amb.wt('lib', 'claude'));
    expect(wtApp + wtLib).not.toMatch(/\s/); // o esperado abaixo assume caminhos sem espaço
    const slnApp = `${wtApp}/App.sln`;
    const git = (w: string) => [
      `Bash(git -C ${w} status:*)`,
      ...DIFF_EXATOS.map((d) => `Bash(git -C ${w} diff${d ? ' ' + d : ''})`),
      ...LOG_EXATOS.map((l) => `Bash(git -C ${w} log ${l})`),
    ];
    const esperadoGit = [...git(wtApp), ...git(wtLib)];
    const esperadoDotnet = [`Bash(dotnet build ${slnApp}:*)`, `Bash(dotnet test ${slnApp}:*)`];

    const esperadoDeny: string[] = [];
    for (const w of [wtApp, wtLib]) esperadoDeny.push(`Bash(git -C ${w} diff --output:*)`, `Bash(git -C ${w} log --output:*)`); // pendência 25
    for (const repo of ['app', 'lib'] as const) {
      for (const p of [amb.wt(repo, 'antigravity'), amb.shared(repo)]) {
        const alvo = caminhoParaRegra(p);
        esperadoDeny.push(`Read(${alvo}/**)`, `Edit(${alvo}/**)`, `Write(${alvo}/**)`);
      }
    }

    const porPapel = Object.fromEntries((await amb.chamadas()).map((c) => [c.papel, c]));
    const base = pastaTarefa(amb.cfg.stateDir, t.id);
    for (const papel of PAPEIS) {
      const j = JSON.parse(await readFile(porPapel[papel]!.settings!, 'utf8')) as { permissions: { allow: string[]; deny: string[] } };
      const dotnet = papel === 'developer' || papel === 'tester';
      expect(j.permissions.allow, papel).toEqual(dotnet ? [...esperadoGit, ...esperadoDotnet] : esperadoGit);
      expect([...j.permissions.deny].sort(), papel).toEqual([...new Set(esperadoDeny)].sort());
      // nenhuma regra de escrita do git, dotnet ef, curl/wget, rm/del, nem git -C genérico
      for (const r of j.permissions.allow) {
        expect(r, `${papel}: ${r}`).not.toMatch(/dotnet ef|git (-C \S+ )?(add|commit|push|reset|clean|restore|checkout|stash)|curl|wget|\brm\b|\bdel\b|git -C:|git:\*/);
      }
      // PowerShell realmente bloqueado em todos os papéis
      expect(porPapel[papel]!.disallowed, papel).toContain('PowerShell');

      // handoff: seção "Comandos permitidos" com as formas exatas; cada forma está coberta por uma regra do settings
      // (a seção "Critérios de aceite verificáveis" do Planner (M10a) repete os comandos do Tester: fica fora desta contagem)
      const handoff = (await readFile(join(base, 'iter-01', `handoff-${papel}.md`), 'utf8')).split('Critérios de aceite verificáveis')[0]!;
      expect(handoff, papel).toContain('Comandos permitidos (somente a ferramenta Bash; a ferramenta PowerShell está bloqueada)');
      const formas = handoff.split('\n').filter((l) => /^ {2}- (git -C|dotnet )/.test(l)).map((l) => l.slice(4));
      expect(formas.length, papel).toBe(dotnet ? 8 : 6);
      for (const f of formas) {
        expect(avaliarComandoBash(j.permissions.allow, j.permissions.deny, f), `${papel}: ${f}`).toBe('permitido');
      }
      expect(handoff.includes('dotnet build'), papel).toBe(dotnet);
      // o handoff não promete PowerShell nem comandos fora da allow-list
      expect(handoff).not.toMatch(/^ {2}- (powershell|cd |rm |curl )/im);
    }
  });

  it('--repos restringe worktrees e solutions do settings e do handoff', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst()] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2, repos: ['lib'] }, depsDe(amb));
    expect(t.status).toBe('done');
    const porPapel = Object.fromEntries((await amb.chamadas()).map((c) => [c.papel, c]));
    const j = JSON.parse(await readFile(porPapel.developer!.settings!, 'utf8')) as { permissions: { allow: string[] } };
    expect(j.permissions.allow).toHaveLength(1 + DIFF_EXATOS.length + LOG_EXATOS.length); // só git do `lib` (status + formas exatas de diff/log); `lib` não tem solution
    expect(j.permissions.allow.every((r) => r.includes(barras(amb.wt('lib', 'claude'))))).toBe(true);
  });

  it('dry-run grava a seção "Comandos permitidos" nos handoffs', async () => {
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2, dryRun: true }, depsDe(amb));
    expect(t.motivo).toBe('dry_run');
    const base = pastaTarefa(amb.cfg.stateDir, t.id);
    const dev = await readFile(join(base, 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(dev).toContain(`dotnet build ${barras(amb.wt('app', 'claude'))}/App.sln --no-restore`);
    expect(await readFile(join(base, 'iter-01', 'handoff-reviewer.md'), 'utf8')).not.toContain('dotnet build');
  });
});

describe('permission_denials: registro e disjuntor (CLIs falsas)', () => {
  let amb: Ambiente;
  beforeAll(async () => {
    amb = await ambienteComSolution();
  });
  afterAll(async () => {
    await amb.destruir();
  });
  beforeEach(async () => {
    await amb.reset();
  });

  const negado = (cmd: string) => ({ tool_name: 'Bash', tool_use_id: 'toolu_x', tool_input: { command: cmd } });

  it('uma negação (abaixo do limite): vai para events.jsonl, task.json, status e summary.md; a tarefa segue', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({ planner: [planner], developer: [dev({ denials: [negado('dotnet publish Solucao.sln')] })], reviewer: [rev], tester: [tst()] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect(t.status).toBe('done');

    const ev = (await lerEventos(amb.cfg.stateDir, t.id)).filter((e) => e.event === 'permission_denied');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ role: 'developer', iter: 1, n: 1, itens: [{ tool: 'Bash', alvo: 'dotnet publish Solucao.sln' }] });
    expect(t.negacoes).toEqual([{ iter: 1, role: 'developer', tool: 'Bash', alvo: 'dotnet publish Solucao.sln' }]);
    const status = (await linhasStatus(amb.cfg)).join('\n');
    expect(status).toContain('1 negação(ões) de permissão');
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('iteração 1, developer: `Bash` → `dotnet publish Solucao.sln`');
  });

  it('sem negações: nenhum evento e o summary diz que não houve', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst()] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect((await lerEventos(amb.cfg.stateDir, t.id)).some((e) => e.event === 'permission_denied' || e.event === 'permission_circuit_breaker')).toBe(false);
    expect(t.negacoes).toBeUndefined();
    expect((await linhasStatus(amb.cfg)).join('\n')).not.toContain('negação');
    expect(await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).toContain('Nenhuma negação de permissão informada pela CLI.');
  });

  it('exatamente no limite (3) não dispara; o disjuntor é "acima do limite"', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({ planner: [planner], developer: [dev({ denials: [negado('a'), negado('b'), negado('c')] })], reviewer: [rev], tester: [tst()] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect(t.status).toBe('done');
    expect(t.negacoes).toHaveLength(3);
  });

  it('acima do limite na iteração (soma de papéis): needs_user permission_denials ANTES do próximo papel', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({
      planner: [planner],
      developer: [dev({ denials: [negado('cd x && git status'), negado('dotnet build outro.sln')] })],
      reviewer: [{ ...rev, denials: [negado('git -C y status'), negado('rm -rf z')] }],
      tester: [tst()],
    });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));

    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('permission_denials');
    // 2 (developer) + 2 (reviewer) = 4 > 3: o Tester NÃO foi chamado
    expect((await amb.chamadas()).map((c) => `${c.papel}:${c.iter}`)).toEqual(['planner:1', 'developer:1', 'reviewer:1']);
    expect(t.detalhe).toMatch(/4 negação\(ões\) de permissão na iteração 1 \(limite 3\)/);
    expect(t.detalhe).toContain('orchestra resume');

    const ev = await lerEventos(amb.cfg.stateDir, t.id);
    expect(ev.find((e) => e.event === 'permission_circuit_breaker')).toMatchObject({ role: 'reviewer', iter: 1, somadas: 4, limite: 3 });
    // o motivo aparece no status e no summary.md
    expect((await linhasStatus(amb.cfg)).join('\n')).toMatch(/needs_user\s+\[permission_denials\]/);
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('**needs_user** (permission_denials)');
    expect(resumo).toContain('4 negação(ões) de permissão na iteração 1');
    expect(resumo).toContain('## Negações de permissão');
  });

  it('a contagem é por iteração e por execução: o resume recomeça do zero e conclui', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    // 1ª chamada do developer: 4 negações (trava); 2ª (após o resume): nenhuma
    await amb.roteiro({
      planner: [planner],
      developer: [dev({ denials: [negado('a'), negado('b'), negado('c'), negado('d')] }), dev()],
      reviewer: [rev],
      tester: [tst()],
    });
    const t1 = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect(t1.motivo).toBe('permission_denials');
    expect((await amb.chamadas()).map((c) => c.papel)).toEqual(['planner', 'developer']);

    const t2 = await retomarTarefa(amb.cfg, t1.id, depsDe(amb));
    expect(t2.status).toBe('done');
    expect((await amb.chamadas()).map((c) => c.papel)).toEqual(['planner', 'developer', 'developer', 'reviewer', 'tester']);
  });
});

describe('disjuntor configurável (limits.maxPermissionDenialsPerIteration)', () => {
  let amb: Ambiente;
  beforeAll(async () => {
    amb = await ambienteComSolution((ws) => {
      ws.limits = { maxPermissionDenialsPerIteration: 0 };
    });
  });
  afterAll(async () => {
    await amb.destruir();
  });
  beforeEach(async () => {
    await amb.reset();
  });

  it('com limite 0, uma única negação já para a tarefa', async () => {
    const { planner, dev, rev, tst } = passos(amb);
    await amb.roteiro({
      planner: [planner],
      developer: [dev({ denials: [{ tool_name: 'PowerShell', tool_input: { command: 'dotnet build x.sln' } }] })],
      reviewer: [rev],
      tester: [tst()],
    });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
    expect(t.motivo).toBe('permission_denials');
    expect(t.detalhe).toMatch(/1 negação\(ões\) .* \(limite 0\)/);
    expect((await amb.chamadas()).map((c) => c.papel)).toEqual(['planner', 'developer']);
  });
});

describe('critérios de aceite estritos (strictAcceptanceCriteria)', () => {
  const relatorioAberto = (status: 'PASSED' | 'FAILED') =>
    ['TEST REPORT (ITER {{iter}})', '- [x] Build passa.', '- [ ] `git status` mostra só o arquivo alvo — não verificado', `TEST STATUS: ${status}`, ''].join('\n');
  const relatorioFechado = ['TEST REPORT (ITER {{iter}})', '- [x] Build passa.', '- [x] `git status` mostra só o arquivo alvo.', 'TEST STATUS: PASSED', ''].join('\n');

  describe('padrão (true)', () => {
    let amb: Ambiente;
    beforeAll(async () => {
      amb = await ambienteComSolution();
    });
    afterAll(async () => {
      await amb.destruir();
    });
    beforeEach(async () => {
      await amb.reset();
    });

    it('PASSED com [ ] em aberto: um reprompt; ao corrigir, conclui', async () => {
      const { planner, dev, rev } = passos(amb);
      await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [{ text: relatorioAberto('PASSED') }, { text: relatorioFechado }] });
      const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
      expect(t.status).toBe('done');
      expect((await amb.chamadas()).filter((c) => c.papel === 'tester')).toHaveLength(2);
      const ev = await lerEventos(amb.cfg.stateDir, t.id);
      expect(ev.find((e) => e.event === 'reprompt' && e.role === 'tester')).toMatchObject({ motivo: expect.stringContaining('1 critério(s) de aceite em aberto') });
      const reprompt = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-tester-reprompt-1.md'), 'utf8');
      expect(reprompt).toContain('critério(s) de aceite em aberto ([ ])');
      expect(reprompt).toContain('TEST STATUS: FAILED');
    });

    it('persistindo em aberto após o reprompt: needs_user acceptance_criteria_open (nunca done)', async () => {
      const { planner, dev, rev } = passos(amb);
      await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [{ text: relatorioAberto('PASSED') }] });
      const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
      expect(t.status).toBe('needs_user');
      expect(t.motivo).toBe('acceptance_criteria_open');
      expect(t.lastStatus?.test).toBeNull();
      expect((await amb.chamadas()).filter((c) => c.papel === 'tester')).toHaveLength(2);
    });

    it('FAILED com [ ] em aberto não é inconsistência: segue para a próxima iteração', async () => {
      const { planner, dev, rev } = passos(amb);
      await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [{ text: relatorioAberto('FAILED') }, { text: relatorioFechado }] });
      const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
      expect(t.status).toBe('done');
      expect(t.iteration).toBe(2);
      expect((await lerEventos(amb.cfg.stateDir, t.id)).some((e) => e.event === 'reprompt' && e.role === 'tester')).toBe(false);
    });
  });

  describe('desligado (false)', () => {
    let amb: Ambiente;
    beforeAll(async () => {
      amb = await ambienteComSolution((ws) => {
        ws.pipeline = { strictAcceptanceCriteria: false };
      });
    });
    afterAll(async () => {
      await amb.destruir();
    });
    beforeEach(async () => {
      await amb.reset();
    });

    it('PASSED com [ ] em aberto é aceito (comportamento anterior)', async () => {
      const { planner, dev, rev } = passos(amb);
      await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [{ text: relatorioAberto('PASSED') }] });
      const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, depsDe(amb));
      expect(t.status).toBe('done');
      expect((await amb.chamadas()).filter((c) => c.papel === 'tester')).toHaveLength(1);
    });
  });
});
