import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { baseWorkspace, raizFicticia, type Workspace } from '../helpers/config.js';
import { resolve } from 'node:path';

const defaults = await loadDefaults();

function resolver(mutar: (ws: Workspace) => void) {
  const ws = baseWorkspace(raizFicticia());
  mutar(ws);
  return () => resolveConfig(ws, defaults, 'teste.json');
}

/** Espera ConfigError cujas mensagens contêm o trecho dado. */
function esperaErro(fn: () => unknown, trecho: string): void {
  let erro: unknown;
  try {
    fn();
  } catch (e) {
    erro = e;
  }
  expect(erro).toBeInstanceOf(ConfigError);
  expect((erro as ConfigError).message).toContain(trecho);
}

describe('resolveConfig: caso válido', () => {
  it('resolve caminhos para absolutos e aplica defaults', () => {
    const cfg = resolveConfig(baseWorkspace(raizFicticia()), defaults, 'teste.json');
    expect(cfg.repos.app?.shared).toBe(resolve(raizFicticia(), 'app'));
    expect(cfg.repos.app?.worktrees.claude).toBe(resolve(raizFicticia(), 'app-claude'));
    expect(cfg.stateDir).toBe(resolve(raizFicticia(), '.orchestra'));
    expect(cfg.bins).toEqual({ claude: 'claude', agy: 'agy' });
    expect(cfg.access).toEqual({ sharedRequiresAuthorization: true, forbidOppositeSuffix: true, crossLaneGuard: false });
  });

  it('merge: workspace sobrescreve só o campo informado de routing.floors', () => {
    const ws = baseWorkspace(raizFicticia());
    ws.routing = { floors: { crossRepo: 6 } };
    const cfg = resolveConfig(ws, defaults, 'teste.json');
    expect(cfg.routing.floors).toEqual({ needsSchemaChange: 4, crossRepo: 6 });
    expect(cfg.routing.defaultTier).toBe(4);
  });

  it('ladder do workspace substitui a dos defaults por inteiro', () => {
    const ws = baseWorkspace(raizFicticia());
    ws.ladder = defaults.ladder.map((e) => ({ ...e }));
    const cfg = resolveConfig(ws, defaults, 'teste.json');
    expect(cfg.ladder).toHaveLength(7);
  });
});

describe('resolveConfig: rejeições (02 §3 e regras de 01 §6)', () => {
  it('root relativo é rejeitado', () => {
    const ws = baseWorkspace('relativo/caminho');
    esperaErro(() => resolveConfig(ws, defaults, 't'), 'root: deve ser um caminho absoluto');
  });

  it('worktree fora de root é rejeitada', () => {
    esperaErro(
      resolver((ws) => (ws.repos.app.worktrees.claude = '../fora-claude')),
      'caminho fora de root',
    );
  });

  it('shared fora de root é rejeitado', () => {
    esperaErro(resolver((ws) => (ws.repos.app.shared = '../fora')), 'repos.app.shared: caminho fora de root');
  });

  it('worktrees repetidas são rejeitadas', () => {
    esperaErro(
      resolver((ws) => {
        ws.repos.app.worktrees.antigravity = 'app-claude';
      }),
      'mesmo caminho de',
    );
  });

  it('pista sem worktree é rejeitada (campo obrigatório)', () => {
    esperaErro(
      resolver((ws) => delete ws.repos.app.worktrees.antigravity),
      'repos.app.worktrees.antigravity',
    );
  });

  it('worktree sem o sufixo da própria pista é rejeitada', () => {
    esperaErro(resolver((ws) => (ws.repos.app.worktrees.claude = 'app-x')), 'sufixo "-claude"');
  });

  it('worktree que contém sufixo da pista oposta é rejeitada', () => {
    esperaErro(
      resolver((ws) => (ws.repos.app.worktrees.claude = 'app-antigravity-claude')),
      'pista oposta',
    );
  });

  it('checkout compartilhado com sufixo de pista é rejeitado', () => {
    esperaErro(resolver((ws) => (ws.repos.app.shared = 'app-claude')), 'não deve ter sufixo');
  });

  it('tier duplicado e tier ausente são rejeitados', () => {
    const ws = baseWorkspace(raizFicticia());
    ws.ladder = defaults.ladder.map((e) => ({ ...e })).map((e) => (e.tier === 6 ? { ...e, tier: 3 } : e));
    let erro: unknown;
    try {
      resolveConfig(ws, defaults, 't');
    } catch (e) {
      erro = e;
    }
    const msg = (erro as ConfigError).message;
    expect(msg).toContain('tier 3 duplicado');
    expect(msg).toContain('tier 6 ausente');
  });

  it('maxEffort menor que effort é rejeitado', () => {
    const ws = baseWorkspace(raizFicticia());
    ws.ladder = defaults.ladder.map((e) => ({ ...e }));
    ws.ladder[0] = { ...ws.ladder[0], effort: 'high', maxEffort: 'low' };
    esperaErro(() => resolveConfig(ws, defaults, 't'), 'menor que effort');
  });

  it('stateDir dentro de repositório gerenciado é rejeitado', () => {
    esperaErro(resolver((ws) => (ws.stateDir = 'app/estado')), 'nada pode ser escrito dentro');
  });

  it('repositório gerenciado dentro de stateDir é rejeitado', () => {
    esperaErro(
      resolver((ws) => {
        ws.stateDir = 'estado';
        ws.repos.app.shared = 'estado/app';
        ws.repos.app.worktrees = { claude: 'estado/app-claude', antigravity: 'estado/app-antigravity' };
      }),
      'não pode estar dentro de stateDir',
    );
  });

  it('schemaRepos com repositório desconhecido é rejeitado', () => {
    esperaErro(resolver((ws) => (ws.schemaRepos = ['backend'])), 'repositório desconhecido: "backend"');
  });

  it('chave desconhecida é rejeitada (schema estrito)', () => {
    esperaErro(resolver((ws) => (ws.repoz = {})), 'chave(s) desconhecida(s): repoz');
  });

  it('instrução de papel vazia é rejeitada', () => {
    esperaErro(
      resolver((ws) => (ws.roles.reviewer.claude.instruction = '')),
      'roles.reviewer.claude.instruction: não pode ser vazio',
    );
  });
});
