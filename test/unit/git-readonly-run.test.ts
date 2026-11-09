import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gitReadonly, GitNaoPermitidoError } from '../../src/git/git.js';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-git-'));
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', dir]);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('gitReadonly', () => {
  it('executa um subcomando permitido dentro do cwd dado', async () => {
    const out = await gitReadonly(dir, ['rev-parse', '--is-inside-work-tree']);
    expect(out.trim()).toBe('true');
  });

  it('recusa comando fora da lista antes de executar', async () => {
    await expect(gitReadonly(dir, ['commit', '--allow-empty', '-m', 'x'])).rejects.toBeInstanceOf(GitNaoPermitidoError);
  });
});
