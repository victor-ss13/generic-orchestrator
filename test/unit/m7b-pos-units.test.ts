import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { comandosParaTarefa } from '../../src/core/comandos.js';
import { secaoComandos } from '../../src/core/handoff.js';
import { caminhosDeLista, caminhosDoPlano, criteriosEmAberto, ehMarcadorVazio, planoIndicaMigration } from '../../src/core/parsers.js';
import {
  caminhoParaComando,
  DIFF_EXATOS,
  LOG_EXATOS,
  comandosDoPapel,
  ferramentasNegadasDoPapel,
  gerarSettingsHardening,
  validarAllowBash,
} from '../../src/providers/hardening.js';
import { baseWorkspace, raizFicticia, type Workspace } from '../helpers/config.js';

const defaults = await loadDefaults();
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;
const WT = 'D:\\ws\\app-claude';
const SLN = 'D:\\ws\\app-claude\\App.sln';

describe('allow-list: comandosDoPapel (caminho fixado na regra)', () => {
  // status por prefixo; diff e log só em formas EXATAS (pendência 25: --output grava arquivo)
  const regrasGit = (w: string) => [
    `Bash(git -C ${w} status:*)`,
    ...DIFF_EXATOS.map((d) => `Bash(git -C ${w} diff${d ? ' ' + d : ''})`),
    ...LOG_EXATOS.map((l) => `Bash(git -C ${w} log ${l})`),
  ];
  const git = regrasGit('D:/ws/app-claude');
  it('developer e tester: git de leitura da worktree + dotnet build/test da solution absoluta', () => {
    for (const papel of ['developer', 'tester'] as const) {
      const c = comandosDoPapel(papel, { worktrees: [WT], solucoes: [SLN] });
      expect(c.regras, papel).toEqual([...git, 'Bash(dotnet build D:/ws/app-claude/App.sln:*)', 'Bash(dotnet test D:/ws/app-claude/App.sln:*)']);
      expect(c.formas, papel).toEqual([
        'git -C D:/ws/app-claude status --porcelain',
        'git -C D:/ws/app-claude diff --stat',
        'git -C D:/ws/app-claude log --oneline -5',
        'dotnet build D:/ws/app-claude/App.sln --no-restore',
        'dotnet test D:/ws/app-claude/App.sln --no-restore',
      ]);
    }
  });
  it('planner e reviewer: só git de leitura (nenhum dotnet), mesmo com solution configurada', () => {
    for (const papel of ['planner', 'reviewer'] as const) {
      const c = comandosDoPapel(papel, { worktrees: [WT], solucoes: [SLN] });
      expect(c.regras, papel).toEqual(git);
      expect(c.formas.some((f) => f.startsWith('dotnet')), papel).toBe(false);
    }
  });
  it('uma regra por worktree da tarefa; sem solution não há dotnet', () => {
    const c = comandosDoPapel('developer', { worktrees: [WT, 'D:\\ws\\lib-claude'], solucoes: [] });
    expect(c.regras).toHaveLength(2 * git.length);
    expect(c.regras.filter((r) => r.includes('lib-claude'))).toHaveLength(git.length);
    expect(c.regras.some((r) => r.includes('dotnet'))).toBe(false);
  });
  it('nunca um git -C genérico: toda regra de git tem o caminho concreto e só status, diff ou log', () => {
    for (const papel of PAPEIS) {
      for (const r of comandosDoPapel(papel, { worktrees: [WT], solucoes: [SLN] }).regras.filter((x) => x.includes('git'))) {
        expect(r, r).toMatch(/^Bash\(git -C D:\/ws\/app-claude (status:\*|diff( [-\w ]+)?|log --oneline( -\d+)?)\)$/);
      }
    }
  });
  it('caminho com espaço vai entre aspas na regra e na forma; metacaractere de shell é recusado', () => {
    expect(caminhoParaComando('D:\\meu ws\\app-claude')).toBe('"D:/meu ws/app-claude"');
    const c = comandosDoPapel('reviewer', { worktrees: ['D:\\meu ws\\app-claude'], solucoes: [] });
    expect(c.regras[0]).toBe('Bash(git -C "D:/meu ws/app-claude" status:*)');
    expect(c.formas[0]).toBe('git -C "D:/meu ws/app-claude" status --porcelain');
    for (const ruim of ['D:\\a;b', 'D:\\a&b', 'D:\\a$b', 'D:\\a`b', 'D:\\a|b', 'D:\\a"b']) {
      expect(() => caminhoParaComando(ruim), ruim).toThrow(/não suportado/);
    }
  });
  it('um caminho cujo nome contém "rm" ou "del" não dispara a trava (a trava olha o comando, não o caminho)', () => {
    expect(() => comandosDoPapel('developer', { worktrees: ['D:\\rm\\del-claude'], solucoes: ['D:\\rm\\del-claude\\X.sln'] })).not.toThrow();
  });
});

describe('allow-list: trava (validarAllowBash)', () => {
  it.each([
    'Bash(dotnet ef database update:*)',
    'Bash(dotnet ef:*)',
    'Bash(dotnet publish D:/x/X.sln:*)',
    'Bash(git add:*)',
    'Bash(git -C D:/x add:*)',
    'Bash(git -C D:/x commit:*)',
    'Bash(git -C D:/x push:*)',
    'Bash(git -C D:/x reset:*)',
    'Bash(git -C D:/x clean:*)',
    'Bash(git -C D:/x restore:*)',
    'Bash(git -C D:/x checkout:*)',
    'Bash(git -C D:/x stash:*)',
    'Bash(git -C:*)',
    'Bash(git -C *)',
    'Bash(git:*)',
    'Bash(git *)',
    'Bash(curl:*)',
    'Bash(wget:*)',
    'Bash(rm:*)',
    'Bash(del:*)',
    'Bash(git -C D:/x status:*; rm -rf D:/x)',
    'Bash(dotnet build D:/x/X.sln && curl http://x:*)',
    'Bash(npm test:*)',
    'PowerShell(dotnet build:*)',
    'dotnet build',
  ])('recusa %s', (regra) => {
    expect(() => validarAllowBash([regra])).toThrow(/proibida/);
    expect(() => gerarSettingsHardening(['D:\\x'], [regra])).toThrow(/proibida/);
  });
  it.each([
    'Bash(git -C D:/x status:*)',
    'Bash(git -C D:/x diff)',
    'Bash(git -C D:/x diff --stat)',
    'Bash(git -C D:/x log --oneline -5)',
    'Bash(git -C "D:/meu ws/x" status:*)',
    'Bash(dotnet build D:/x/X.sln:*)',
    'Bash(dotnet test D:/x/X.sln:*)',
  ])('aceita %s', (regra) => {
    expect(() => validarAllowBash([regra])).not.toThrow();
  });
});

describe('PowerShell bloqueado e settings por papel', () => {
  it('PowerShell está em --disallowedTools de TODOS os papéis; Edit/Write só nos somente leitura', () => {
    for (const papel of PAPEIS) expect(ferramentasNegadasDoPapel(papel), papel).toContain('PowerShell');
    for (const papel of ['planner', 'reviewer'] as const) expect(ferramentasNegadasDoPapel(papel)).toEqual(expect.arrayContaining(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']));
    for (const papel of ['developer', 'tester'] as const) expect(ferramentasNegadasDoPapel(papel)).toEqual(['PowerShell']);
  });
  it('settings gerado: allow do papel antes do deny; deny intacto', () => {
    const c = comandosDoPapel('tester', { worktrees: [WT], solucoes: [SLN] });
    const j = JSON.parse(gerarSettingsHardening(['D:\\ws\\app-antigravity'], c.regras)) as { permissions: { allow: string[]; deny: string[] } };
    expect(Object.keys(j.permissions)).toEqual(['allow', 'deny']);
    expect(j.permissions.allow).toEqual(c.regras);
    expect(j.permissions.deny).toEqual(['Read(//d/ws/app-antigravity/**)', 'Edit(//d/ws/app-antigravity/**)', 'Write(//d/ws/app-antigravity/**)']);
  });
});

describe('comandosParaTarefa e seção "Comandos permitidos"', () => {
  const ws = baseWorkspace(raizFicticia());
  ws.repos.app.solution = 'src/App.sln';
  ws.repos.lib = { shared: 'lib', worktrees: { claude: 'lib-claude', antigravity: 'lib-antigravity' } };
  const cfg = resolveConfig(ws, defaults, 'teste.json');

  it('só a pista do Claude tem allow-list; --repos restringe worktrees e solutions', () => {
    expect(comandosParaTarefa(cfg, 'antigravity', ['app'], 'developer')).toBeUndefined();
    const c = comandosParaTarefa(cfg, 'claude', ['app'], 'developer')!;
    expect(c.regras.filter((r) => r.includes('lib-claude'))).toHaveLength(0);
    expect(c.regras.some((r) => r.endsWith('/app-claude/src/App.sln:*)'))).toBe(true);
    const todos = comandosParaTarefa(cfg, 'claude', undefined, 'developer')!;
    expect(todos.regras.filter((r) => r.includes('lib-claude'))).toHaveLength(1 + DIFF_EXATOS.length + LOG_EXATOS.length); // lib sem solution: só git
  });
  it('seção do handoff: formas exatas, uma por linha; vazia sem comandos', () => {
    expect(secaoComandos(undefined)).toEqual([]);
    expect(secaoComandos([])).toEqual([]);
    const linhas = secaoComandos(['git -C D:/x status --porcelain']);
    expect(linhas[0]).toMatch(/^Comandos permitidos \(somente a ferramenta Bash; a ferramenta PowerShell está bloqueada\)/);
    expect(linhas[0]).toContain('EXATAMENTE');
    expect(linhas[1]).toBe('  - git -C D:/x status --porcelain');
  });
});

describe('defeito 19: planoIndicaMigration com negação em formato de rótulo', () => {
  const nao: Array<[string, string]> = [
    ['rótulo "Migration: não."', 'Migration: não.'],
    ['rótulo em negrito', '**Migration: não.** Só comentários.'],
    ['travessão', 'Migration — não'],
    ['seção real do M7b', '- Nenhuma tabela, coluna, índice ou constraint afetados.\n- **Migration: não.** Só comentários; o mapeamento EF Core e o `ContextModelSnapshot` não mudam.'],
    ['"não mudam" sem rótulo', 'O ContextModelSnapshot não muda.'],
    ['"não afeta"', 'Não afeta tabelas nem colunas.'],
    ['nenhuma migration', 'Nenhuma migration; sem alteração de schema.'],
    ['não há', 'Não há migration.'],
    ['seção vazia', ''],
    ['só "Nenhum."', 'Nenhum.'],
  ];
  const sim: Array<[string, string]> = [
    ['migration: sim', 'Migration: sim.'],
    ['criar migration', '- Criar a migration AddCampoX (nova coluna X na tabela Y).'],
    ['nova coluna', 'Adicionar coluna Foo na tabela Bar.'],
    ['negação com ressalva "mas"', 'Migration: não, mas criar índice em Bar.'],
    ['negação com "porém"', 'Não há migration anterior, porém será criada uma nova tabela.'],
    ['hífen simples não é rótulo de negação', 'Criar migration - incluir rollback.'],
    ['"não" fora de rótulo/estrutura de negação', 'Atualizar o schema e a tabela; não esquecer o snapshot.'],
  ];
  it.each(nao)('NÃO indica migration: %s', (_n, texto) => {
    expect(planoIndicaMigration(texto)).toBe(false);
  });
  it.each(sim)('indica migration: %s', (_n, texto) => {
    expect(planoIndicaMigration(texto)).toBe(true);
  });
});

describe('defeito 20: "Nenhum" não é arquivo', () => {
  it.each(['Nenhum', 'Nenhum.', 'nenhuma', 'Nenhuma.', '**Nenhum.**', 'N/A', 'n/a', '—', '–', 'Não há', 'Não há nenhum.', 'não se aplica', 'Nada.', 'none'])(
    'ehMarcadorVazio(%s)',
    (item) => {
      expect(ehMarcadorVazio(item)).toBe(true);
    },
  );
  it.each(['src/a.ts', 'Nenhum.cs', 'src/nenhum/a.ts', 'Nada.cs', 'NA/x.cs'])('não é marcador: %s', (item) => {
    expect(ehMarcadorVazio(item)).toBe(false);
  });
  it('listas do plano: "- Nenhum." e "- nenhuma" viram lista vazia; caminhos reais continuam', () => {
    expect(caminhosDoPlano('- Nenhum.')).toEqual([]);
    expect(caminhosDoPlano('- nenhum\n- N/A')).toEqual([]);
    expect(caminhosDoPlano('- src/a.ts — muda\n- Nenhum.\n- src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(caminhosDeLista('Nenhum.')).toEqual([]);
    expect(caminhosDeLista('a.ts, b.ts')).toEqual(['a.ts', 'b.ts']);
  });
});

describe('defeito 21: critérios de aceite em aberto', () => {
  it('detecta [ ] com ou sem marcador de lista, ignora [x] e blocos de código', () => {
    const rel = [
      'TEST REPORT (ITER 3)',
      '- [x] Build passa.',
      '  - [ ] `git status` mostra só este arquivo — não verificado',
      '[ ] outro critério',
      '* [ ] terceiro',
      '```',
      '- [ ] exemplo dentro de código',
      '```',
      'TEST STATUS: PASSED',
    ].join('\n');
    expect(criteriosEmAberto(rel)).toEqual(['`git status` mostra só este arquivo — não verificado', 'outro critério', 'terceiro']);
  });
  it('sem critérios em aberto: lista vazia', () => {
    expect(criteriosEmAberto('TEST REPORT\n- [x] ok\n- [X] ok\nTEST STATUS: PASSED')).toEqual([]);
    expect(criteriosEmAberto('')).toEqual([]);
  });
});

describe('config: limits, strictAcceptanceCriteria e solution', () => {
  const resolver = (mutar: (ws: Workspace) => void) => {
    const ws = baseWorkspace(raizFicticia());
    mutar(ws);
    return () => resolveConfig(ws, defaults, 'teste.json');
  };
  const erro = (fn: () => unknown): string => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      return (e as ConfigError).message;
    }
    throw new Error('esperava ConfigError');
  };

  it('padrões: disjuntor em 3 e critérios estritos ligados; o workspace sobrescreve', () => {
    const cfg = resolver(() => undefined)();
    expect(cfg.limits.maxPermissionDenialsPerIteration).toBe(3);
    expect(cfg.pipeline.strictAcceptanceCriteria).toBe(true);
    const outro = resolver((ws) => {
      ws.limits = { maxPermissionDenialsPerIteration: 0 };
      ws.pipeline = { strictAcceptanceCriteria: false };
    })();
    expect(outro.limits.maxPermissionDenialsPerIteration).toBe(0);
    expect(outro.pipeline.strictAcceptanceCriteria).toBe(false);
    expect(outro.pipeline.maxIterations).toBe(5); // o resto do pipeline continua do default
  });
  it('valores inválidos de limits são recusados', () => {
    expect(erro(resolver((ws) => (ws.limits = { maxPermissionDenialsPerIteration: -1 })))).toContain('limits');
    expect(erro(resolver((ws) => (ws.limits = { maxPermissionDenialsPerIteration: 1.5 })))).toContain('limits');
  });
  it('solution: relativa à worktree, .sln/.slnx; absoluta, com ".." ou outra extensão é recusada', () => {
    expect(resolver((ws) => (ws.repos.app.solution = 'src/App.sln'))().repos.app?.solution).toBe('src/App.sln');
    expect(resolver((ws) => (ws.repos.app.solution = 'App.slnx'))().repos.app?.solution).toBe('App.slnx');
    expect(resolver(() => undefined)().repos.app?.solution).toBeUndefined();
    for (const ruim of ['D:\\x\\App.sln', '/abs/App.sln', '..\\App.sln', 'a/../../App.sln', 'App.csproj']) {
      expect(erro(resolver((ws) => (ws.repos.app.solution = ruim))), ruim).toContain('repos.app.solution');
    }
  });
});
