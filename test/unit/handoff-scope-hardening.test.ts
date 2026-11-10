import { describe, expect, it } from 'vitest';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { HandoffGrandeDemais, montarHandoff, ORCAMENTO_PADRAO } from '../../src/core/handoff.js';
import { ehArquivoDeTeste, globParaRegex, varrerPorCaminhosProibidos } from '../../src/core/scope-guard.js';
import { caminhoParaRegra, ferramentasNegadasDoPapel, gerarSettingsHardening, regrasDeny } from '../../src/providers/hardening.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

const defaults = await loadDefaults();
const cfg: ResolvedConfig = resolveConfig(baseWorkspace(raizFicticia()), defaults, 't.json');

const PLANO = `# PLANO — sintético
## 1. Objetivo
- algo
## 3. Arquivos a ALTERAR
- app/x.ts — muda`;

function base(extra: Partial<Parameters<typeof montarHandoff>[0]> = {}) {
  return {
    papel: 'developer' as const,
    iter: 1,
    taskId: 'T-1',
    descricao: 'tarefa sintética',
    lane: 'claude' as const,
    cfg,
    autorizacoes: [],
    plano: PLANO,
    recentes: {},
    ...extra,
  };
}

describe('handoff (02 §6)', () => {
  it('contém as pastas da pista, a proibição do sufixo oposto e a instrução do papel', () => {
    const h = montarHandoff(base());
    expect(h.texto).toContain('Ferramenta/pista: claude');
    expect(h.texto).toContain(cfg.repos.app!.worktrees.claude);
    expect(h.texto).toContain(cfg.repos.app!.worktrees.antigravity); // pasta do sufixo oposto, listada como proibida
    expect(h.texto).toContain('Pastas proibidas');
    expect(h.texto).toContain('proibidas (sem autorização)');
    expect(h.texto).toContain('Autorizações: nenhuma');
    expect(h.texto).toContain('Saída exigida:');
  });

  it('autorização explícita aparece com a tarefa', () => {
    const h = montarHandoff(base({ autorizacoes: ['app'] }));
    expect(h.texto).toContain('"autorizado pelo usuário na tarefa T-1"');
    expect(h.texto).toContain('liberadas: app');
  });

  it('inclui o plano inteiro e os relatórios recentes', () => {
    const h = montarHandoff(
      base({ papel: 'reviewer', recentes: { dev: 'DEV REPORT (ITER 1)\n- Alterados: x.ts' } }),
    );
    expect(h.texto).toContain(PLANO);
    expect(h.texto).toContain('DEV REPORT (ITER 1)');
    expect(h.texto).toContain('REVIEW STATUS: APPROVED | REJECTED');
  });

  it('orçamento: nunca corta o plano nem os relatórios recentes; estoura com erro claro', () => {
    const planoGrande = PLANO + '\n' + 'x'.repeat(ORCAMENTO_PADRAO);
    expect(() => montarHandoff(base({ plano: planoGrande }))).toThrow(HandoffGrandeDemais);
    const relatorioGrande = 'y'.repeat(ORCAMENTO_PADRAO);
    expect(() => montarHandoff(base({ recentes: { dev: relatorioGrande } }))).toThrow(/orçamento/);
  });

  it('relatórios antigos são omitidos quando o orçamento aperta, sem tocar nos recentes', () => {
    const antigo = 'z'.repeat(ORCAMENTO_PADRAO); // sozinho não cabe
    const h = montarHandoff(base({ papel: 'reviewer', recentes: { dev: 'DEV REPORT (ITER 2)\n- Alterados: ok.ts' }, antigos: [antigo] }));
    expect(h.antigosOmitidos).toBe(1);
    expect(h.texto).toContain('relatório(s) de iterações anteriores omitidos');
    expect(h.texto).toContain('DEV REPORT (ITER 2)');
    expect(h.texto).toContain(PLANO);
  });

  it('relatório antigo pequeno cabe e é incluído inteiro', () => {
    const h = montarHandoff(base({ papel: 'reviewer', antigos: ['REVIEW REPORT (ITER 1)\nREVIEW STATUS: REJECTED'] }));
    expect(h.antigosOmitidos).toBe(0);
    expect(h.texto).toContain('REVIEW STATUS: REJECTED');
  });
});

describe('globs e testPathGlobs (Tester só altera teste)', () => {
  it.each([
    ['**/*.spec.ts', 'src/app/x.spec.ts', true],
    ['**/*.spec.ts', 'src/app/x.ts', false],
    ['**/*Test*/**', 'src/MeuProjetoTests/Foo.cs', true],
    ['**/*Test*/**', 'src/Servico/Foo.cs', false],
    ['**/*.test.ts', 'test.ts', false],
    ['src/?.ts', 'src/a.ts', true],
  ])('glob %s contra %s → %s', (g, caminho, esperado) => {
    expect(globParaRegex(g).test(caminho)).toBe(esperado);
  });

  it('ehArquivoDeTeste aceita barra invertida do Windows', () => {
    expect(ehArquivoDeTeste('src\\app\\x.spec.ts', ['**/*.spec.ts'])).toBe(true);
  });
});

describe('hardening do Claude (deny por caminho)', () => {
  it('converte caminho Windows em regra //C:/... e gera deny de leitura, edição e escrita', () => {
    expect(caminhoParaRegra('C:\\ws\\app-antigravity')).toBe('//c/ws/app-antigravity');
    const regras = regrasDeny(['C:\\ws\\app-antigravity']);
    expect(regras).toEqual([
      'Read(//c/ws/app-antigravity/**)',
      'Edit(//c/ws/app-antigravity/**)',
      'Write(//c/ws/app-antigravity/**)',
    ]);
  });

  it('ferramentas negadas por papel: Reviewer e Planner sem escrita; Developer e Tester sem restrição', () => {
    expect(ferramentasNegadasDoPapel('reviewer')).toEqual(expect.arrayContaining(['Edit', 'Write']));
    expect(ferramentasNegadasDoPapel('planner')).toContain('Write');
    expect(ferramentasNegadasDoPapel('developer')).toEqual(['PowerShell']);
    expect(ferramentasNegadasDoPapel('tester')).toEqual(['PowerShell']);
  });

  it('JSON do --settings contém permissions.deny', () => {
    const j = JSON.parse(gerarSettingsHardening(['C:\\x']));
    expect(j.permissions.deny).toContain('Read(//c/x/**)');
  });
});

describe('varredura stream-json (U9, best-effort)', () => {
  it('acha caminho proibido em qualquer linha, com barras invertidas ou normais', () => {
    const linhas = [
      '{"type":"assistant","tool_use":{"input":{"file_path":"C:\\\\ws\\\\app-antigravity\\\\a.ts"}}}',
      '{"type":"result","result":"ok"}',
    ];
    const achados = varrerPorCaminhosProibidos(linhas, ['C:\\ws\\app-antigravity']);
    expect(achados).toEqual([{ linha: 1, caminho: 'c:/ws/app-antigravity' }]);
  });
});
