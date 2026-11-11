import { describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { comandosDoTesterParaTarefa, comandosParaTarefa, comandosRecomendadosParaTarefa } from '../../src/core/comandos.js';
import { montarHandoff, secaoRegraLiteral, secaoValidacao } from '../../src/core/handoff.js';
import { planoIndicaMigration } from '../../src/core/parsers.js';
import { lerFlagValidacao, UsoInvalido } from '../../src/core/run.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

/** M10a-2 (bloco A): validação build-only (A-1), regra literal de critérios (A-2) e parser de migration (A-3). */
const defaults = await loadDefaults();
const ws = baseWorkspace(raizFicticia());
(ws.repos as Record<string, Record<string, unknown>>).app!.solution = 'App.sln';
const cfg = resolveConfig(ws, defaults, 'teste.json');
const PAPEIS = ['planner', 'developer', 'reviewer', 'tester'] as const;

describe('A-3: planoIndicaMigration com negação em forma de pergunta/resposta', () => {
  const nao: Array<[string, string]> = [
    ['frase real do plano do agy', '- Tabelas/colunas/índices/constraints afetados: Nenhum.\n- Migration necessária? Não.\n- Compatibilidade com dados existentes / rollback: Totalmente compatível.'],
    ['"Migration necessária? Não."', 'Migration necessária? Não.'],
    ['"Requer migration? não"', 'Requer migration? não'],
    ['"Migration: não"', 'Migration: não'],
    ['"sem migration"', 'Sem migration.'],
    ['pergunta com "Nenhuma."', 'Migration necessária? Nenhuma.'],
    ['em negrito', '- **Migration necessária?** Não.'],
  ];
  const sim: Array<[string, string]> = [
    ['"Migration necessária? Sim"', 'Migration necessária? Sim'],
    ['"Migration necessária? Sim, criar tabela"', '- Migration necessária? Sim, criar a tabela Foo.'],
    ['"Será necessária uma migration"', 'Será necessária uma migration para a nova coluna.'],
    ['"Requer migration? sim"', 'Requer migration? sim'],
    ['pergunta "não" com ressalva', 'Migration necessária? Não, mas criar índice em Bar.'],
    ['negação em outra linha não anula a positiva', 'Tabelas afetadas: Nenhum.\nMigration necessária? Sim.'],
  ];
  it.each(nao)('NÃO indica migration: %s', (_n, texto) => {
    expect(planoIndicaMigration(texto)).toBe(false);
  });
  it.each(sim)('indica migration: %s', (_n, texto) => {
    expect(planoIndicaMigration(texto)).toBe(true);
  });
});

describe('A-1: flag --validation', () => {
  it('aceita build-only e full; ausente = undefined', () => {
    expect(lerFlagValidacao('build-only')).toBe('build-only');
    expect(lerFlagValidacao('full')).toBe('full');
    expect(lerFlagValidacao(undefined)).toBeUndefined();
  });
  it('recusa valor inválido com UsoInvalido (exit 1 na CLI)', () => {
    for (const v of ['', 'build', 'BUILD-ONLY', 'tests', 'none']) expect(() => lerFlagValidacao(v), v).toThrow(UsoInvalido);
    expect(() => lerFlagValidacao('x')).toThrow(/--validation.*build-only.*full/);
  });
});

describe('A-1: allow-list efetiva por modo (pista Claude)', () => {
  const f = (papel: (typeof PAPEIS)[number], modo?: 'build-only' | 'full') => comandosParaTarefa(cfg, 'claude', ['app'], papel, modo)!;
  it('build-only: developer e tester NÃO têm dotnet test (regras e formas); mantêm dotnet build e git de leitura', () => {
    for (const papel of ['developer', 'tester'] as const) {
      const c = f(papel, 'build-only');
      expect(c.regras.some((r) => /dotnet test/.test(r)), papel).toBe(false);
      expect(c.formas.some((r) => /dotnet test/.test(r)), papel).toBe(false);
      expect(c.regras.some((r) => /^Bash\(dotnet build /.test(r)), papel).toBe(true);
      expect(c.formas.some((r) => /^git -C .* status --porcelain$/.test(r)), papel).toBe(true);
    }
  });
  it('full (e padrão sem argumento) continua com dotnet test para developer e tester', () => {
    for (const modo of ['full', undefined] as const) {
      for (const papel of ['developer', 'tester'] as const) {
        expect(f(papel, modo).regras.some((r) => /dotnet test/.test(r)), `${papel}/${modo}`).toBe(true);
      }
    }
  });
  it('planner e reviewer nunca têm dotnet (qualquer modo)', () => {
    for (const modo of ['full', 'build-only'] as const) for (const papel of ['planner', 'reviewer'] as const) expect(f(papel, modo).regras.some((r) => /dotnet/.test(r))).toBe(false);
  });
  it('comandos do Tester (regra do Planner) acompanham o modo', () => {
    expect(comandosDoTesterParaTarefa(cfg, 'claude', ['app'], 'build-only')!.some((c) => /dotnet test/.test(c))).toBe(false);
    expect(comandosDoTesterParaTarefa(cfg, 'claude', ['app'])!.some((c) => /dotnet test/.test(c))).toBe(true);
  });
  it('Antigravity: comandos recomendados já não trazem dotnet test (nenhum modo); sem allow-list', () => {
    expect(comandosParaTarefa(cfg, 'antigravity', ['app'], 'tester', 'build-only')).toBeUndefined();
    expect(comandosRecomendadosParaTarefa(cfg, 'antigravity', ['app'], 'tester')!.some((c) => /dotnet test/.test(c))).toBe(false);
  });
});

describe('A-1: texto da restrição no handoff (derivado do modo, não do texto da tarefa)', () => {
  it('build-only na pista Claude: todos os papéis declaram que dotnet test está negado', () => {
    for (const papel of PAPEIS) {
      const linhas = secaoValidacao('build-only', 'claude', papel).join('\n');
      expect(linhas, papel).toMatch(/build-only/);
      expect(linhas, papel).toMatch(/dotnet test/);
      expect(linhas, papel).toMatch(/negad/i);
    }
  });
  it('Planner: critérios só verificáveis por dotnet build e git status|diff --stat|log', () => {
    const t = secaoValidacao('build-only', 'claude', 'planner').join('\n');
    expect(t).toMatch(/dotnet build/);
    expect(t).toMatch(/git status/);
    expect(t).toMatch(/diff --stat/);
    expect(t).toMatch(/log/);
    expect(t).toMatch(/SOMENTE|somente/);
  });
  it('Antigravity: vira recomendação (não imposta) e cita a limitação', () => {
    const t = secaoValidacao('build-only', 'antigravity', 'tester').join('\n');
    expect(t).toMatch(/recomenda/i);
    expect(t).toMatch(/não imposta|não é imposta/i);
    expect(t).toMatch(/dotnet test/);
  });
  it('modo full ou ausente: nenhuma seção', () => {
    expect(secaoValidacao('full', 'claude', 'tester')).toEqual([]);
    expect(secaoValidacao(undefined, 'claude', 'tester')).toEqual([]);
  });
  it('montarHandoff inclui a seção com o modo e NÃO depende da descrição da tarefa', () => {
    const base = { iter: 1, taskId: 't1', descricao: 'qualquer coisa, sem falar em validação', lane: 'claude' as const, cfg, autorizacoes: [], recentes: {}, plano: 'P' };
    for (const papel of PAPEIS) {
      const com = montarHandoff({ ...base, papel, validacao: 'build-only' }).texto;
      const sem = montarHandoff({ ...base, papel }).texto;
      expect(com, papel).toMatch(/build-only/);
      expect(sem, papel).not.toMatch(/build-only/);
    }
  });
});

describe('A-2: regra literal de critérios no handoff do Tester', () => {
  it('seção existe e manda avaliar cada critério exatamente como escrito, citando a evidência', () => {
    const t = secaoRegraLiteral().join('\n');
    expect(t).toMatch(/exatamente como (está )?escrito/i);
    expect(t).toMatch(/atribuível/i);
    expect(t).toMatch(/git diff --stat/);
    expect(t).toMatch(/evidência/i);
    expect(t).toMatch(/outros módulos/i);
  });
  it('só o Tester recebe a regra (independe do modo de validação)', () => {
    const base = { iter: 1, taskId: 't1', descricao: 'x', lane: 'claude' as const, cfg, autorizacoes: [], recentes: {}, plano: 'P' };
    for (const papel of PAPEIS) {
      const texto = montarHandoff({ ...base, papel }).texto;
      if (papel === 'tester') expect(texto).toMatch(/exatamente como (está )?escrito/i);
      else expect(texto, papel).not.toMatch(/exatamente como (está )?escrito/i);
    }
  });
  it('não enfraquece o rigor: a regra não cria categoria "não verificável por ambiente" nem dispensa itens [ ]', () => {
    const t = secaoRegraLiteral().join('\n');
    expect(t).not.toMatch(/não verificável por ambiente/i);
    expect(t).toMatch(/\[ \]|em aberto|reprov/i);
  });
});
