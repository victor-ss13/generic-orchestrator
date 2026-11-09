import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertGitReadonly, GitNaoPermitidoError } from '../../src/git/git.js';
import { montarHandoff } from '../../src/core/handoff.js';
import { adquirirLock, liberarLock, nomeArquivoLock } from '../../src/core/locks.js';
import { cortarPlano, extrairPlano, planoIndicaMigration } from '../../src/core/parsers.js';
import { recuperarInterrompidas } from '../../src/core/recovery.js';
import { codigoDeSaida, escolherRepos, validarOpcoesRun } from '../../src/core/run.js';
import { atualizarTarefa, criarTarefa, lerTarefa, tarefaEstacionada } from '../../src/core/state.js';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { caminhoParaRegra, gerarSettingsHardening, regrasDeny } from '../../src/providers/hardening.js';
import { baseWorkspace } from '../helpers/config.js';
import { PLANO_COM_MIGRATION, PLANO_SEM_MIGRATION } from '../helpers/pipeline-env.js';

describe('planoIndicaMigration (lock decidido pelo PLANO)', () => {
  it.each([
    ['Nenhuma migration; sem alteração de schema.', false],
    ['Nenhuma', false],
    ['nenhum impacto', false],
    ['N/A', false],
    ['-', false],
    ['Não há alteração de banco de dados.', false],
    ['Sem migration. Apenas leitura da tabela Pacientes.', false],
    ['', false],
    ['- Criar a migration AddCampoX (nova coluna X na tabela Y).', true],
    ['Nova migração para adicionar o índice IX_Paciente_Cpf', true],
    ['Alterar schema: adicionar coluna Observacao; atualizar ModelSnapshot', true],
    ['**Migration**: `20261109_AddFoo`', true],
    ['Sem migration para a tabela A, mas nova coluna B exige migration.', true],
    ['Será necessário um Add-Migration', true],
  ])('%j → %s', (texto, esperado) => {
    expect(planoIndicaMigration(texto)).toBe(esperado);
  });

  it('migration citada só dentro de bloco de código não conta', () => {
    expect(planoIndicaMigration('Nenhuma migration.\n```\ndotnet ef migrations add X\n```')).toBe(false);
  });

  it('o plano de exemplo é lido pelas seções configuradas', () => {
    const defaults = { alterar: 3, criar: 4, impactoBd: 5, criteriosAceite: 8, estrategiaTestes: 9, foraDeEscopo: 10 };
    const a = extrairPlano(PLANO_SEM_MIGRATION, defaults);
    const b = extrairPlano(PLANO_COM_MIGRATION, defaults);
    expect(a.ok && planoIndicaMigration(a.secoes.impactoBd!)).toBe(false);
    expect(b.ok && planoIndicaMigration(b.secoes.impactoBd!)).toBe(true);
  });

  it('cortarPlano descarta o preâmbulo antes do título', () => {
    expect(cortarPlano('Claro! Aqui está.\n\n# PLANO — x\n## 1. a\n')).toBe('# PLANO — x\n## 1. a\n');
    expect(cortarPlano('sem título')).toBe('sem título\n');
  });
});

describe('hardening do Claude: regressão do formato //c/caminho/**', () => {
  it.each([
    ['C:\\ws\\app-antigravity', '//c/ws/app-antigravity'],
    ['c:\\ws\\app-antigravity', '//c/ws/app-antigravity'],
    ['D:/Dev/git/app', '//d/Dev/git/app'],
    ['D:\\\\Dev\\\\git\\\\app', '//d/Dev/git/app'],
    ['C:\\ws\\app\\', '//c/ws/app'],
    ['C:/ws//app///sub', '//c/ws/app/sub'],
    ['C:\\ws\\a\\..\\b\\.\\c', '//c/ws/b/c'],
    ['E:\\Meus Projetos\\app claude', '//e/Meus Projetos/app claude'],
    ['C:\\', '//c'],
    ['/home/u/ws/app', '//home/u/ws/app'],
    ['/home/u/ws/app/', '//home/u/ws/app'],
    ['//servidor/share/app', '//servidor/share/app'],
  ])('%j → %s', (entrada, esperado) => {
    expect(caminhoParaRegra(entrada)).toBe(esperado);
  });

  it('nunca gera a forma ineficaz //C:/', () => {
    for (const p of ['C:\\x', 'D:\\a\\b', 'z:/c']) {
      const regra = caminhoParaRegra(p);
      expect(regra).not.toMatch(/:/);
      expect(regra).toMatch(/^\/\/[a-z]\//);
    }
  });

  it('caminho relativo é erro (a regra mudaria de significado conforme o cwd)', () => {
    expect(() => caminhoParaRegra('app-claude')).toThrow(/relativo/);
    expect(() => caminhoParaRegra('..\\x')).toThrow(/relativo/);
  });

  it('regras Read/Edit/Write por caminho, sem duplicatas, e JSON do --settings', () => {
    const regras = regrasDeny(['C:\\ws\\a', 'C:/ws/a/']);
    expect(regras).toEqual(['Read(//c/ws/a/**)', 'Edit(//c/ws/a/**)', 'Write(//c/ws/a/**)']);
    expect(JSON.parse(gerarSettingsHardening(['C:\\ws\\a'])).permissions.deny).toEqual(regras);
  });
});

describe('lista branca de git do M7 (somente leitura)', () => {
  it.each([
    ['diff --stat HEAD', ['diff', '--stat', 'HEAD']],
    ['diff --binary HEAD', ['diff', '--binary', 'HEAD']],
    ['ls-files --others --exclude-standard -z', ['ls-files', '--others', '--exclude-standard', '-z']],
  ])('permite %s', (_n, args) => {
    expect(() => assertGitReadonly(args)).not.toThrow();
  });

  it.each([
    ['diff --binary sem HEAD', ['diff', '--binary']],
    ['diff --binary com --output', ['diff', '--binary', '--output=x', 'HEAD']],
    ['ls-files -o fora da forma exata', ['ls-files', '-o']],
    ['ls-files --deleted', ['ls-files', '--deleted']],
    ['apply', ['apply', 'x.patch']],
    ['restore', ['restore', '--source=HEAD', '.']],
    ['clean', ['clean', '-fd']],
  ])('bloqueia %s', (_n, args) => {
    expect(() => assertGitReadonly(args)).toThrow(GitNaoPermitidoError);
  });
});

describe('lock com nome de recurso (migrations:<repo>)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orch-lock-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('nome do arquivo não contém ":" (no Windows criaria um fluxo alternativo do NTFS)', async () => {
    expect(nomeArquivoLock('migrations:backend')).toBe('migrations_backend.lock');
    expect(nomeArquivoLock('lanes')).toBe('lanes.lock');
    const r = await adquirirLock(dir, 'migrations:backend', { taskId: 't1' });
    expect(r.ok).toBe(true);
    expect(await readdir(join(dir, 'locks'))).toEqual(['migrations_backend.lock']);
    const segundo = await adquirirLock(dir, 'migrations:backend', { taskId: 't2' });
    expect(segundo.ok).toBe(false);
    expect(await liberarLock(dir, 'migrations:backend')).toBe(true);
    expect(await readdir(join(dir, 'locks'))).toEqual([]);
  });
});

describe('handoff (M7)', () => {
  let cfg: ReturnType<typeof resolveConfig>;
  beforeAll(async () => {
    const ws = baseWorkspace('/ws') as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    ws.repos.lib = { shared: 'lib', worktrees: { claude: 'lib-claude', antigravity: 'lib-antigravity' } };
    cfg = resolveConfig(ws, await loadDefaults(), '/ws/orchestra.config.json');
  });
  const base = () => ({ papel: 'reviewer' as const, iter: 2, taskId: 't', descricao: 'd', lane: 'claude' as const, cfg, autorizacoes: [] as string[], plano: 'P' });

  it('rótulo da iteração de cada relatório recente (Reviewer lê o DEV REPORT da própria iteração)', () => {
    const h = montarHandoff({ ...base(), recentes: { dev: 'D2', review: 'R1' }, iterRecentes: { dev: 2, review: 1 } }).texto;
    expect(h).toContain('DEV REPORT (ITER 2):\nD2');
    expect(h).toContain('REVIEW REPORT (ITER 1):\nR1');
  });

  it('sem iterRecentes mantém o comportamento do M6 (iter - 1)', () => {
    expect(montarHandoff({ ...base(), recentes: { dev: 'D' } }).texto).toContain('DEV REPORT (ITER 1):');
  });

  it('só as worktrees dos repos da tarefa entram em "Pastas permitidas"', () => {
    const todos = montarHandoff({ ...base(), recentes: {} }).texto;
    expect(todos).toMatch(/- .*app-claude/);
    expect(todos).toMatch(/- .*lib-claude/);
    const so = montarHandoff({ ...base(), repos: ['lib'], recentes: {} }).texto;
    expect(so).toContain('lib-claude');
    expect(so.split('Pastas proibidas')[0]).not.toContain('app-claude');
  });

  it('correção de reprompt vai antes das regras e depois da saída exigida', () => {
    const h = montarHandoff({ ...base(), recentes: {}, correcao: 'status ausente' }).texto;
    expect(h.indexOf('Saída exigida')).toBeLessThan(h.indexOf('Correção exigida'));
    expect(h.indexOf('Correção exigida')).toBeLessThan(h.indexOf('Regras:'));
    expect(h).toContain('status ausente');
  });
});

describe('tarefa estacionada (esperando pista/lock) não é "interrompida"', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orch-park-'));
    await mkdir(dir, { recursive: true });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('waiting_lane/waiting_lock sem pid ficam como estão; com pid morto viram interrupted', async () => {
    const a = await criarTarefa(dir, 'a');
    await atualizarTarefa(dir, a.id, { status: 'waiting_lock', pid: null });
    const b = await criarTarefa(dir, 'b');
    await atualizarTarefa(dir, b.id, { status: 'waiting_lane', pid: 2_000_000_000 });
    const c = await criarTarefa(dir, 'c');
    await atualizarTarefa(dir, c.id, { status: 'developing', pid: null });
    const recuperadas = (await recuperarInterrompidas({ stateDir: dir })).map((t) => t.id).sort();
    expect(recuperadas).toEqual([b.id, c.id].sort());
    expect((await lerTarefa(dir, a.id))?.status).toBe('waiting_lock');
    expect(tarefaEstacionada({ status: 'waiting_lock', pid: null })).toBe(true);
    expect(tarefaEstacionada({ status: 'waiting_lock', pid: 123 })).toBe(false);
  });
});

describe('opções do run', () => {
  const cfg = { repos: { backend: {}, front: {} } } as never;

  it('--repos do usuário vence a classificação; sem nenhum dos dois = todos os repos', () => {
    expect(escolherRepos(cfg, ['front'], { repos: ['backend'] })).toEqual({ repos: ['front'], origem: 'usuario' });
    expect(escolherRepos(cfg, undefined, { repos: ['backend'] })).toEqual({ repos: ['backend'], origem: 'classificacao' });
    expect(escolherRepos(cfg, undefined, { repos: [] })).toEqual({ repos: ['backend', 'front'], origem: 'todos' });
    expect(escolherRepos(cfg, [], undefined)).toEqual({ repos: ['backend', 'front'], origem: 'todos' });
  });

  it('validação de uso', () => {
    expect(() => validarOpcoesRun(cfg, { descricao: '  ' })).toThrow(/vazia/);
    expect(() => validarOpcoesRun(cfg, { descricao: 'x', tier: 0 })).toThrow(/--tier/);
    expect(() => validarOpcoesRun(cfg, { descricao: 'x', tier: 2.5 })).toThrow(/--tier/);
    expect(() => validarOpcoesRun(cfg, { descricao: 'x', repos: ['nada'] })).toThrow(/--repos.*nada/);
    expect(() => validarOpcoesRun(cfg, { descricao: 'x', authorize: ['nada'] })).toThrow(/--authorize.*nada/);
    expect(() => validarOpcoesRun(cfg, { descricao: 'x', tier: 3, repos: ['backend'], authorize: ['front'] })).not.toThrow();
  });

  it('códigos de saída: 0 done; 2 blocked/needs_user/estacionada; 3 failed', () => {
    expect(codigoDeSaida({ status: 'done' })).toBe(0);
    expect(codigoDeSaida({ status: 'blocked' })).toBe(2);
    expect(codigoDeSaida({ status: 'needs_user' })).toBe(2);
    expect(codigoDeSaida({ status: 'waiting_lane' })).toBe(2);
    expect(codigoDeSaida({ status: 'failed' })).toBe(3);
  });
});
