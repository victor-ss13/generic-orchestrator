import { describe, expect, it } from 'vitest';
import { assertGitReadonly, GitNaoPermitidoError } from '../../src/git/git.js';

describe('lista branca de git (somente leitura)', () => {
  it.each([
    ['status --porcelain', ['status', '--porcelain']],
    ['rev-parse --is-inside-work-tree', ['rev-parse', '--is-inside-work-tree']],
    ['rev-parse --show-toplevel', ['rev-parse', '--show-toplevel']],
    ['diff --stat', ['diff', '--stat']],
    ['diff --name-status', ['diff', '--name-status']],
    ['worktree list --porcelain', ['worktree', 'list', '--porcelain']],
  ])('permite %s', (_nome, args) => {
    expect(() => assertGitReadonly(args)).not.toThrow();
  });

  it.each([
    ['commit', ['commit', '-m', 'x']],
    ['push', ['push']],
    ['reset --hard', ['reset', '--hard']],
    ['clean -fd', ['clean', '-fd']],
    ['checkout -- .', ['checkout', '--', '.']],
    ['restore .', ['restore', '.']],
    ['stash', ['stash']],
    ['worktree add', ['worktree', 'add', 'x']],
    ['worktree remove', ['worktree', 'remove', 'x']],
    ['status sem --porcelain (forma não listada)', ['status']],
    ['status com flag extra', ['status', '--porcelain', '--ignored']],
    ['diff com --output (escreve arquivo)', ['diff', '--output=x']],
    ['subcomando vazio', []],
  ])('bloqueia %s', (_nome, args) => {
    expect(() => assertGitReadonly(args)).toThrow(GitNaoPermitidoError);
  });
});
