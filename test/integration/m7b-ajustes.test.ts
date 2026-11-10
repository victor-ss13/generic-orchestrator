import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarRun } from '../../src/core/run.js';
import { lerEventos, pastaTarefa } from '../../src/core/state.js';
import { linhasStatus } from '../../src/core/visao.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import {
  bashPermitidoDoPapel,
  caminhoParaRegra,
  gerarSettingsHardening,
  validarAllowBash,
} from '../../src/providers/hardening.js';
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
 * Ajustes pré-M7b: allow-list de Bash por papel no --settings e registro das permission_denials.
 * Só CLIs falsas; nenhuma chamada real.
 */
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;
const GIT_LEITURA = ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)'];

describe('allow-list de Bash por papel (unidade)', () => {
  it('developer e tester: dotnet build/test + leitura do git; planner e reviewer: só leitura do git', () => {
    expect(bashPermitidoDoPapel('developer')).toEqual(['Bash(dotnet build:*)', 'Bash(dotnet test:*)', ...GIT_LEITURA]);
    expect(bashPermitidoDoPapel('tester')).toEqual(['Bash(dotnet build:*)', 'Bash(dotnet test:*)', ...GIT_LEITURA]);
    expect(bashPermitidoDoPapel('planner')).toEqual(GIT_LEITURA);
    expect(bashPermitidoDoPapel('reviewer')).toEqual(GIT_LEITURA);
  });

  it.each([
    'Bash(dotnet ef database update:*)',
    'Bash(dotnet ef:*)',
    'Bash(git add:*)',
    'Bash(git commit:*)',
    'Bash(git push:*)',
    'Bash(git reset:*)',
    'Bash(git clean:*)',
    'Bash(git restore:*)',
    'Bash(git checkout:*)',
    'Bash(git stash:*)',
    'Bash(curl:*)',
    'Bash(wget:*)',
    'Bash(rm:*)',
    'Bash(del:*)',
  ])('recusa gerar settings com a regra proibida %s', (regra) => {
    expect(() => validarAllowBash([regra])).toThrow(/proibida/);
    expect(() => gerarSettingsHardening(['D:\\x'], [regra])).toThrow(/proibida/);
  });

  it('nenhuma regra de nenhum papel contém comando proibido', () => {
    const proibido = /dotnet ef|git (add|commit|push|reset|clean|restore|checkout|stash)|curl|wget|\brm\b|\bdel\b/i;
    for (const papel of PAPEIS) {
      for (const r of bashPermitidoDoPapel(papel)) expect(r, `${papel}: ${r}`).not.toMatch(proibido);
    }
  });

  it('sem allow, o settings continua só com deny (compatível com o formato anterior)', () => {
    const j = JSON.parse(gerarSettingsHardening(['D:\\x'])) as { permissions: Record<string, string[]> };
    expect(Object.keys(j.permissions)).toEqual(['deny']);
  });
});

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

describe('pipeline com CLIs falsas', () => {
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
  const planner: PassoRoteiro = { text: PLANO_SEM_MIGRATION };
  const dev = (extra: Partial<PassoRoteiro> = {}): PassoRoteiro => ({
    text: devReport('{{iter}}'),
    writes: editaProducao(amb.wt('app', 'claude'), 'dev-{{iter}}'),
    ...extra,
  });
  const rev: PassoRoteiro = { text: reviewReport('{{iter}}', 'APPROVED') };
  const tst: PassoRoteiro = { text: testReport('{{iter}}', 'PASSED') };

  it('arquivo de settings gerado por papel: allow do papel + deny dos caminhos proibidos (regressão)', async () => {
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, deps());
    expect(t.status).toBe('done');

    const porPapel = Object.fromEntries((await amb.chamadas()).map((c) => [c.papel, c]));
    const esperadoDeny: string[] = [];
    for (const repo of ['app', 'lib'] as const) {
      for (const p of [amb.wt(repo, 'antigravity'), amb.shared(repo)]) {
        const alvo = caminhoParaRegra(p);
        esperadoDeny.push(`Read(${alvo}/**)`, `Edit(${alvo}/**)`, `Write(${alvo}/**)`);
      }
    }
    for (const papel of PAPEIS) {
      const j = JSON.parse(await readFile(porPapel[papel]!.settings!, 'utf8')) as { permissions: { allow: string[]; deny: string[] } };
      expect(j.permissions.allow, papel).toEqual(bashPermitidoDoPapel(papel));
      expect([...j.permissions.deny].sort(), papel).toEqual([...new Set(esperadoDeny)].sort());
      // os deny de caminho continuam presentes e nenhuma regra proibida entrou no allow
      expect(j.permissions.allow.join(' '), papel).not.toMatch(/dotnet ef|git (add|commit|push|reset|clean|restore|checkout|stash)|curl|wget/);
    }
    // developer/tester compilam; planner/reviewer não
    for (const papel of ['developer', 'tester']) {
      const j = JSON.parse(await readFile(porPapel[papel]!.settings!, 'utf8')) as { permissions: { allow: string[] } };
      expect(j.permissions.allow).toContain('Bash(dotnet build:*)');
    }
    for (const papel of ['planner', 'reviewer']) {
      const j = JSON.parse(await readFile(porPapel[papel]!.settings!, 'utf8')) as { permissions: { allow: string[] } };
      expect(j.permissions.allow.some((r) => r.includes('dotnet'))).toBe(false);
    }
  });

  it('permission_denials: vão para events.jsonl, task.json, orchestra status e summary.md', async () => {
    const negado = { tool_name: 'Bash', tool_use_id: 'toolu_x', tool_input: { command: 'dotnet publish Solucao.sln' } };
    await amb.roteiro({ planner: [planner], developer: [dev({ denials: [negado] })], reviewer: [rev], tester: [tst] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, deps());
    expect(t.status).toBe('done');

    const ev = (await lerEventos(amb.cfg.stateDir, t.id)).filter((e) => e.event === 'permission_denied');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ role: 'developer', iter: 1, n: 1, itens: [{ tool: 'Bash', alvo: 'dotnet publish Solucao.sln' }] });

    expect(t.negacoes).toEqual([{ iter: 1, role: 'developer', tool: 'Bash', alvo: 'dotnet publish Solucao.sln' }]);

    const status = (await linhasStatus(amb.cfg)).join('\n');
    expect(status).toContain('1 negação(ões) de permissão');
    expect(status).toContain('Bash → dotnet publish Solucao.sln');

    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('## Negações de permissão');
    expect(resumo).toContain('iteração 1, developer: `Bash` → `dotnet publish Solucao.sln`');
  });

  it('sem negações: nenhum evento permission_denied e o summary diz que não houve', async () => {
    await amb.roteiro({ planner: [planner], developer: [dev()], reviewer: [rev], tester: [tst] });
    const t = await executarRun(amb.cfg, { descricao: 'ajustar constante', tier: 2 }, deps());
    expect((await lerEventos(amb.cfg.stateDir, t.id)).some((e) => e.event === 'permission_denied')).toBe(false);
    expect(t.negacoes).toBeUndefined();
    expect((await linhasStatus(amb.cfg)).join('\n')).not.toContain('negação');
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toContain('Nenhuma negação de permissão informada pela CLI.');
  });
});
