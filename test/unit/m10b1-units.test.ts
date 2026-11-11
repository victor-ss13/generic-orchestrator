import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { loadDefaults, resolveConfig } from '../../src/config/load.js';
import { secaoPlanoDiff } from '../../src/core/handoff.js';
import { caminhosDoPlano, extrairPlano } from '../../src/core/parsers.js';
import { compararPlanoDiff } from '../../src/core/plano-diff.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

/** M10b1 (B1-2): parser de arquivos previstos (pendência 39) e comparação plano × diff (pendência 18). Fixtures genéricas. */
const defaults = await loadDefaults();

/** Seção 3 no formato real do plano: 1 arquivo e vários sub-itens que descrevem propriedades. */
const SECAO_3_REAL = [
  '- `src/Domain/Sample/Widget.cs`: inserir `/// <summary>` acima de cada uma das 6 propriedades. Nenhuma linha existente é removida ou alterada.',
  '  - `Id`: identificador único (chave primária) do widget.',
  '  - `Name`: nome do widget; obrigatório.',
  '  - `Description`: finalidade do widget; obrigatória.',
  '  - `Order`: posição de exibição; deve ser maior que zero.',
  '  - `OwnerId`: chave estrangeira do dono ao qual o widget pertence.',
  '  - `Owner`: navegação para o dono; validada em `Validate()`.',
].join('\n');

describe('defeito 39: caminhosDoPlano não conta sub-itens (propriedades) como arquivos', () => {
  it('fixture no formato real: 1 arquivo + 6 sub-itens ⇒ 1 caminho', () => {
    expect(caminhosDoPlano(SECAO_3_REAL)).toEqual(['src/Domain/Sample/Widget.cs']);
  });

  it('o plano inteiro: caminhosAlterar tem 1 item e caminhosCriar nenhum', () => {
    const plano = ['# PLANO — doc', '## 3. Arquivos a ALTERAR', SECAO_3_REAL, '## 4. Arquivos a CRIAR', '- Nenhum.', '## 5. Impacto no BD', '- Nenhum.', '## 8. Critérios de aceite', '- [ ] build passa.', '## 9. Estratégia de testes', '- build', '## 10. Fora de escopo', '- tudo o mais', ''].join('\n');
    const r = extrairPlano(plano, { alterar: 3, criar: 4, impactoBd: 5, criteriosAceite: 8, estrategiaTestes: 9, foraDeEscopo: 10 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.caminhosAlterar).toEqual(['src/Domain/Sample/Widget.cs']);
      expect(r.caminhosCriar).toEqual([]);
    }
  });

  it('formatos antigos continuam: "- caminho — nota", lista com vírgula, marcador vazio', () => {
    expect(caminhosDoPlano('- src/a.ts — muda\n- Nenhum.\n- src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(caminhosDoPlano('- Nenhum.')).toEqual([]);
    expect(caminhosDoPlano('- nenhum\n- N/A')).toEqual([]);
    expect(caminhosDoPlano('- src/a.ts, src/b.ts')).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('só contam caminhos: identificadores, texto livre e trechos de código não são arquivos', () => {
    expect(caminhosDoPlano('- `Id`: identificador\n- `Validate()`: método\n- Comentários XML nas propriedades públicas.')).toEqual([]);
    expect(caminhosDoPlano('- `/// <summary>` acima de cada propriedade')).toEqual([]);
  });

  it('formas de caminho: crase, barras invertidas, pasta, absoluto, arquivo sem pasta com extensão conhecida', () => {
    expect(caminhosDoPlano('- `src\\Domain\\X.cs`: muda')).toEqual(['src\\Domain\\X.cs']);
    expect(caminhosDoPlano('- src/Domain/')).toEqual(['src/Domain/']);
    expect(caminhosDoPlano('- D:/ws/app-claude/src/a.ts: muda')).toEqual(['D:/ws/app-claude/src/a.ts']);
    expect(caminhosDoPlano('- Program.cs — ajuste')).toEqual(['Program.cs']);
  });

  it('listagem aninhada de arquivos (sub-itens que SÃO caminhos) é preservada', () => {
    expect(caminhosDoPlano('- Backend:\n  - src/a.ts: muda\n  - src/b.ts: muda')).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('linha de texto com caminho no meio (nível principal): pega o primeiro caminho', () => {
    expect(caminhosDoPlano('- Atualizar src/a.ts para documentar')).toEqual(['src/a.ts']);
  });

  it('sem duplicatas', () => {
    expect(caminhosDoPlano('- src/a.ts: parte 1\n- src/a.ts: parte 2')).toEqual(['src/a.ts']);
  });
});

describe('B1-2b: compararPlanoDiff (puro)', () => {
  const ctx = { prefixos: ['sample-claude', 'D:/ws/sample-claude'], testPathGlobs: ['**/*.test.*', '**/*.spec.*'] };
  const cmp = (previstos: string[], alterados: string[]) => compararPlanoDiff({ previstos, alterados, ...ctx });

  it('igual: nada fora do plano e nada faltando', () => {
    const r = cmp(['src/a.ts'], ['src/a.ts']);
    expect(r).toMatchObject({ ok: true, extras: [], faltando: [], semLista: false });
  });
  it('arquivo extra: aparece em extras', () => {
    const r = cmp(['src/a.ts'], ['src/a.ts', 'src/b.ts']);
    expect(r).toMatchObject({ ok: false, extras: ['src/b.ts'], faltando: [] });
  });
  it('arquivo faltando: previsto e não alterado', () => {
    const r = cmp(['src/a.ts', 'src/c.ts'], ['src/a.ts']);
    expect(r).toMatchObject({ ok: false, extras: [], faltando: ['src/c.ts'] });
  });
  it('plano sem lista de arquivos: semLista, sem veredito de divergência', () => {
    const r = cmp([], ['src/a.ts']);
    expect(r).toMatchObject({ semLista: true, ok: true, extras: [], faltando: [] });
  });
  it('arquivos de teste alterados não contam como extras', () => {
    const r = cmp(['src/a.ts'], ['src/a.ts', 'src/a.test.ts', 'tests/b.spec.ts']);
    expect(r.ok).toBe(true);
  });
  it('tolera prefixo da worktree (relativo e absoluto), barras, caixa e ./', () => {
    expect(cmp(['sample-claude/src/A.ts'], ['src/a.ts']).ok).toBe(true);
    expect(cmp(['D:/ws/sample-claude/src/a.ts'], ['src/a.ts']).ok).toBe(true);
    expect(cmp(['.\\src\\a.ts'], ['src/a.ts']).ok).toBe(true);
    expect(cmp(['SRC/a.TS'], ['src/a.ts']).ok).toBe(true);
  });
  it('pasta prevista cobre os arquivos dentro dela', () => {
    expect(cmp(['src/Domain/'], ['src/Domain/x.cs', 'src/Domain/y.cs']).ok).toBe(true);
    expect(cmp(['src/Domain/'], ['src/Other/x.cs'])).toMatchObject({ ok: false, extras: ['src/Other/x.cs'], faltando: ['src/Domain/'] });
  });
  it('sufixo só vale em fronteira de segmento (b.ts não cobre ab.ts)', () => {
    expect(cmp(['b.ts'], ['ab.ts'])).toMatchObject({ ok: false, extras: ['ab.ts'], faltando: ['b.ts'] });
  });
  it('sem alterações e com plano: tudo faltando', () => {
    expect(cmp(['src/a.ts'], [])).toMatchObject({ ok: false, faltando: ['src/a.ts'], extras: [] });
  });
});

describe('B1-2b: handoff do Reviewer — seção plano × diff', () => {
  it('lista previstos, alterados, fora do plano e faltando', () => {
    const t = secaoPlanoDiff({ iter: 1, previstos: ['src/a.ts'], alterados: ['src/a.ts', 'src/b.ts'], extras: ['src/b.ts'], faltando: [] }).join('\n');
    expect(t).toMatch(/Plano × diff/);
    expect(t).toMatch(/src\/b\.ts/);
    expect(t).toMatch(/fora do plano/i);
  });
  it('sem divergência (undefined/null): nenhuma seção', () => {
    expect(secaoPlanoDiff(undefined)).toEqual([]);
    expect(secaoPlanoDiff(null)).toEqual([]);
  });
});

describe('B1-2b: configuração pipeline.planDiffCheck', () => {
  const ws = baseWorkspace(raizFicticia());
  it('padrão warn', () => {
    expect(defaults.pipeline.planDiffCheck).toBe('warn');
    expect(resolveConfig(ws, defaults, 'teste.json').pipeline.planDiffCheck).toBe('warn');
  });
  it.each(['warn', 'block', 'off'] as const)('aceita %s', (v) => {
    expect(resolveConfig({ ...ws, pipeline: { planDiffCheck: v } }, defaults, 'teste.json').pipeline.planDiffCheck).toBe(v);
  });
  it('recusa valor desconhecido', () => {
    expect(() => resolveConfig({ ...ws, pipeline: { planDiffCheck: 'talvez' } }, defaults, 'teste.json')).toThrow(ConfigError);
  });
});
