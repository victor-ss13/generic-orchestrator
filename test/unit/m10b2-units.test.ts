import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertGitReadonly, gitReadonly, GitNaoPermitidoError, temOpcaoDeSaida } from '../../src/git/git.js';
import { avaliarComandoBash, comandosDoPapel, gerarSettingsHardening, validarAllowBash } from '../../src/providers/hardening.js';

/** M10b2 (bloco A): regra `--output` (A-5) e demais itens. Sem chamadas reais; repositórios git descartáveis em tmp. */
const WT = 'D:\\ws\\app-claude';
const WTC = 'D:/ws/app-claude';
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;

describe('A-5 (pendência 25): git diff/log --output grava arquivo — negado na whitelist estática', () => {
  const ruins: string[][] = [
    ['diff', '--output=evil.txt'],
    ['diff', '--output', 'evil.txt'],
    ['diff', '--stat', '--output=evil.txt'],
    ['diff', '--stat', '--output', 'evil.txt'],
    ['diff', '--name-status', '--output=evil.txt'],
    ['diff', '--binary', 'HEAD', '--output=evil.txt'],
    ['log', '--output=evil.txt'],
    ['log', '--oneline', '--output', 'evil.txt'],
    ['diff', '--outpu=evil.txt'], // abreviação aceita pelo git
    ['diff', '--out=evil.txt'],
    ['status', '--porcelain', '--output=evil.txt'],
  ];
  it.each(ruins)('recusa git %s', (...args) => {
    expect(temOpcaoDeSaida(args)).toBe(true);
    expect(() => assertGitReadonly(args)).toThrow(GitNaoPermitidoError);
  });
  it('controle: as formas permitidas de hoje continuam passando', () => {
    for (const ok of [['diff', '--stat'], ['diff', '--name-status'], ['diff', '--binary', 'HEAD'], ['status', '--porcelain'], ['rev-parse', 'HEAD']]) {
      expect(temOpcaoDeSaida(ok)).toBe(false);
      expect(() => assertGitReadonly(ok)).not.toThrow();
    }
  });

  describe('de ponta a ponta com um repositório descartável', () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), 'orch-output-'));
      const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir, stdio: 'ignore' });
      git('init', '-q', '-b', 'main');
      await writeFile(join(dir, 'a.txt'), 'um\n');
      git('add', '.');
      git('commit', '-q', '-m', 'init');
      await writeFile(join(dir, 'a.txt'), 'um\ndois\n');
    });
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    it('gitReadonly com --output rejeita e NÃO cria o arquivo; sem a opção funciona', async () => {
      for (const args of [['diff', '--stat', '--output=evil.txt'], ['diff', '--stat', '--output', 'evil.txt']]) {
        await expect(gitReadonly(dir, args)).rejects.toThrow(/não permitido/);
      }
      expect(existsSync(join(dir, 'evil.txt'))).toBe(false);
      expect(await gitReadonly(dir, ['diff', '--stat'])).toMatch(/a\.txt/);
    });
  });
});

describe('A-5: allow-list efetiva do Claude nega --output em todas as variações', () => {
  const variacoes = [
    `git -C ${WTC} diff --output=evil.txt`,
    `git -C ${WTC} diff --output evil.txt`,
    `git -C ${WTC} diff --stat --output=evil.txt`,
    `git -C ${WTC} diff --stat --output evil.txt`,
    `git -C ${WTC} diff --output=/tmp/x --stat`,
    `git -C ${WTC} diff --stat -- . --output=evil.txt`,
    `git -C ${WTC} diff --name-only --output=evil.txt`,
    `git -C ${WTC} log --output=evil.txt`,
    `git -C ${WTC} log --oneline --output evil.txt`,
    `git -C ${WTC} log --oneline -5 --output=evil.txt`,
    `git -C ${WTC} log -p --output=evil.txt`,
    `git -C ${WTC} diff --stat HEAD --output=evil.txt`,
  ];
  const permitidos = [
    `git -C ${WTC} status --porcelain`,
    `git -C ${WTC} diff`,
    `git -C ${WTC} diff --stat`,
    `git -C ${WTC} diff --name-only`,
    `git -C ${WTC} log --oneline -5`,
    `git -C ${WTC} log --oneline`,
  ];
  for (const papel of PAPEIS) {
    it(`${papel}: nenhuma variação de --output passa; os comandos normais continuam permitidos`, () => {
      const c = comandosDoPapel(papel, { worktrees: [WT], solucoes: [] });
      for (const v of variacoes) expect(avaliarComandoBash(c.regras, c.negar, v), `${papel}: ${v}`).toBe('negado');
      for (const v of permitidos) expect(avaliarComandoBash(c.regras, c.negar, v), `${papel}: ${v}`).toBe('permitido');
    });
  }

  it('as formas do handoff (as que o agente recebe) estão todas permitidas', () => {
    for (const papel of PAPEIS) {
      const c = comandosDoPapel(papel, { worktrees: [WT], solucoes: ['D:\\ws\\app-claude\\App.sln'] });
      for (const f of c.formas) expect(avaliarComandoBash(c.regras, c.negar, f), `${papel}: ${f}`).toBe('permitido');
    }
  });

  it('o settings gerado traz as regras deny de --output (diff e log) e continua com os deny de caminho', () => {
    const c = comandosDoPapel('developer', { worktrees: [WT], solucoes: [] });
    const j = JSON.parse(gerarSettingsHardening(['D:\\ws\\app-antigravity'], c.regras, c.negar)) as { permissions: { allow: string[]; deny: string[] } };
    expect(j.permissions.deny).toContain(`Bash(git -C ${WTC} diff --output:*)`);
    expect(j.permissions.deny).toContain(`Bash(git -C ${WTC} log --output:*)`);
    expect(j.permissions.deny.some((r) => r.startsWith('Read(//d/ws/app-antigravity'))).toBe(true);
  });

  it('o validador recusa qualquer regra de allow com --output ou diff/log com curinga', () => {
    for (const r of [
      `Bash(git -C ${WTC} diff --output:*)`,
      `Bash(git -C ${WTC} diff --output=x)`,
      `Bash(git -C ${WTC} log --output evil.txt)`,
      `Bash(git -C ${WTC} diff:*)`,
      `Bash(git -C ${WTC} log:*)`,
      `Bash(git -C ${WTC} diff --stat:*)`,
    ]) {
      expect(() => validarAllowBash([r]), r).toThrow(/proibida/);
    }
    expect(() => validarAllowBash([`Bash(git -C ${WTC} diff --stat)`, `Bash(git -C ${WTC} log --oneline -5)`, `Bash(git -C ${WTC} status:*)`])).not.toThrow();
  });
});

// (os demais itens do bloco A acrescentam seus testes abaixo)
void mkdir;
