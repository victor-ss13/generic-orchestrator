import { describe, expect, it } from 'vitest';
import { mensagemFinal } from '../../src/core/run.js';
import type { Tarefa } from '../../src/core/state.js';

// Validação do README: a mensagem de tarefa estacionada por worktree suja dizia "Libere-a", o que sugeria
// `lane release`; mas `lane release` NÃO limpa a worktree. A mensagem deve mandar commitar ou descartar.
describe('mensagemFinal: tarefa estacionada (waiting_lane)', () => {
  const t = {
    id: '20260101-0000-abcd',
    status: 'waiting_lane',
    motivo: 'worktree da pista claude não está limpa: app (1 alteração(ões))',
    detalhe: null,
  } as unknown as Tarefa;

  it('orienta a commitar ou descartar a worktree suja e a usar resume', () => {
    const texto = mensagemFinal(t, { stateDir: '/tmp/estado' }).join('\n');
    expect(texto).toMatch(/commite ou descarte/);
    expect(texto).toContain('orchestra resume 20260101-0000-abcd');
    expect(texto).not.toMatch(/Libere-a/);
  });
});
