import { describe, expect, it } from 'vitest';
import { loadDefaults } from '../../src/config/load.js';
import {
  assinaturaDoReviewer,
  assinaturaDoTester,
  criteriosNaoVerificaveis,
  mesmoMotivo,
  menorTeto,
  palavrasDoTitulo,
  parseLimitePorFerramenta,
} from '../../src/core/limites.js';
import { montarHandoff, secaoCriteriosVerificaveis } from '../../src/core/handoff.js';
import { resolveConfig } from '../../src/config/load.js';
import { baseWorkspace, raizFicticia } from '../helpers/config.js';

const configMinima = () => baseWorkspace(raizFicticia());

/** Relatórios sintéticos no formato do TEST REPORT (sem texto de projeto real). */
const TESTE_ITER1 = [
  'TEST REPORT (ITER 1)',
  '- Build: OK',
  '- Critérios de aceite:',
  '  - [x] Todas as propriedades comentadas',
  '  - [ ] BOM UTF-8 — não verificado. A busca por U+FEFF deu 0 ocorrências, mas a ferramenta de leitura remove o BOM.',
  '- Falhas:',
  '  - Critério "BOM UTF-8 sem BOM" não verificável com as ferramentas liberadas — AMBIENTE (restrição de comandos).',
  'TEST STATUS: FAILED',
].join('\n');

const TESTE_ITER2 = [
  'TEST REPORT (ITER 2)',
  '- Build: OK',
  '- Critérios de aceite:',
  '  - [x] Todas as propriedades comentadas',
  '  - [ ] UTF-8 sem BOM: não verificado. Nenhum comando liberado lê bytes do arquivo.',
  '- Falhas:',
  '  - Critério "UTF-8 sem BOM" não verificável com as ferramentas liberadas — AMBIENTE.',
  'TEST STATUS: FAILED',
].join('\n');

const TESTE_OUTRO_MOTIVO = [
  'TEST REPORT (ITER 3)',
  '- Critérios de aceite:',
  '  - [ ] O build da solution passa sem erros novos.',
  '- Falhas:',
  '  - Erro CS0103 em Servico.cs: nome inexistente no contexto atual.',
  'TEST STATUS: FAILED',
].join('\n');

describe('A-1: "mesmo motivo de falha" (core/limites.ts)', () => {
  it('título do item: tira acento, caixa, aspas e palavras vazias', () => {
    expect(palavrasDoTitulo('BOM UTF-8 — não verificado. A busca por U+FEFF…')).toEqual(['bom', 'utf']);
    expect(palavrasDoTitulo('UTF-8 sem BOM: não verificado.')).toEqual(['bom', 'utf']);
    expect(palavrasDoTitulo('Critério "BOM UTF-8 sem BOM" não verificável com as ferramentas liberadas — AMBIENTE')).toEqual(['bom', 'utf']);
  });

  it('o mesmo critério descrito com outras palavras em iterações diferentes é o MESMO motivo', () => {
    expect(mesmoMotivo(assinaturaDoTester(TESTE_ITER1), assinaturaDoTester(TESTE_ITER2))).toBe(true);
  });

  it('motivos diferentes não casam', () => {
    expect(mesmoMotivo(assinaturaDoTester(TESTE_ITER1), assinaturaDoTester(TESTE_OUTRO_MOTIVO))).toBe(false);
  });

  it('sem itens extraíveis nunca é "o mesmo" (não dá para afirmar)', () => {
    const vazio = ['TEST REPORT (ITER 1)', 'TEST STATUS: FAILED'].join('\n');
    expect(assinaturaDoTester(vazio)).toEqual([]);
    expect(mesmoMotivo(assinaturaDoTester(vazio), assinaturaDoTester(vazio))).toBe(false);
  });

  it('comparação é simétrica: um motivo a mais em uma das falhas deixa de ser o mesmo', () => {
    const a = assinaturaDoTester(TESTE_ITER1);
    const b = [...a, ['servico', 'inexistente']];
    expect(mesmoMotivo(a, b)).toBe(false);
    expect(mesmoMotivo(b, a)).toBe(false);
  });

  it('Reviewer: o achado é o texto, não o local (arquivo:linha) nem o número F', () => {
    const r1 = ['REVIEW REPORT (ITER 1)', '[F1][MAJOR] src/a.ts:10 — falta tratar erro de rede — corrigir', 'REVIEW STATUS: REJECTED'].join('\n');
    const r2 = ['REVIEW REPORT (ITER 2)', '[F3][MAJOR] src/a.ts:42 — falta tratar erro de rede — corrigir', 'REVIEW STATUS: REJECTED'].join('\n');
    const r3 = ['REVIEW REPORT (ITER 3)', '[F1][MAJOR] src/a.ts:10 — nome de variável confuso — corrigir', 'REVIEW STATUS: REJECTED'].join('\n');
    expect(mesmoMotivo(assinaturaDoReviewer(r1), assinaturaDoReviewer(r2))).toBe(true);
    expect(mesmoMotivo(assinaturaDoReviewer(r1), assinaturaDoReviewer(r3))).toBe(false);
  });
});

describe('A-3/A-4: flags de limite e tetos', () => {
  it('"8" vale para as duas ferramentas; "claude=8,antigravity=4" por ferramenta', () => {
    expect(parseLimitePorFerramenta('8', '--max-calls', 1, 100)).toEqual({ claude: 8, antigravity: 8 });
    expect(parseLimitePorFerramenta('claude=8,antigravity=4', '--max-calls', 1, 100)).toEqual({ claude: 8, antigravity: 4 });
    expect(parseLimitePorFerramenta('antigravity=1', '--max-tier', 1, 6)).toEqual({ antigravity: 1 });
  });

  it('valores inválidos explicam o problema em português', () => {
    expect(() => parseLimitePorFerramenta('0', '--max-calls', 1, 100)).toThrow(/--max-calls: valor inválido "0"/);
    expect(() => parseLimitePorFerramenta('7', '--max-tier', 1, 6)).toThrow(/de 1 a 6/);
    expect(() => parseLimitePorFerramenta('opus=2', '--max-tier', 1, 6)).toThrow(/item inválido "opus=2"/);
    expect(() => parseLimitePorFerramenta('claude=x', '--max-tier', 1, 6)).toThrow(/valor inválido "x"/);
  });

  it('vale o teto mais restritivo entre a config e a flag', () => {
    expect(menorTeto(8, 5)).toBe(5);
    expect(menorTeto(undefined, 5)).toBe(5);
    expect(menorTeto(3, undefined)).toBe(3);
    expect(menorTeto(undefined, undefined)).toBeUndefined();
  });
});

describe('A-2: critérios não verificáveis no plano e regra no handoff do Planner', () => {
  const padroes = lerPadroes();
  function lerPadroes(): string[] {
    return [String.raw`\bBOM\b`, String.raw`\bbytes?\b`, 'encoding|codifica[cç][aã]o', String.raw`\bUTF-?8\b`, String.raw`\bCRLF\b|fim de linha|\bEOL\b`];
  }

  it('acusa BOM/bytes/encoding/EOL e deixa passar critérios verificáveis', () => {
    const secao = [
      '- [ ] As 6 propriedades têm <summary> em português.',
      '- [ ] Arquivo em UTF-8 sem BOM, com acentos preservados.',
      '- [ ] O diff contém apenas linhas inseridas (git diff --stat).',
      '- [ ] Sem alteração de fim de linha (CRLF).',
      '- [ ] dotnet build passa.',
    ].join('\n');
    const ruins = criteriosNaoVerificaveis(secao, padroes);
    expect(ruins).toHaveLength(2);
    expect(ruins[0]).toContain('UTF-8 sem BOM');
    expect(ruins[1]).toContain('CRLF');
    expect(criteriosNaoVerificaveis(secao, [])).toEqual([]); // lista vazia desliga
  });

  it('os padrões padrão de defaults.json são regex válidas e acusam o critério real do M10a', async () => {
    const d = await loadDefaults();
    expect(d.pipeline.unverifiableCriteriaPatterns.length).toBeGreaterThan(0);
    expect(criteriosNaoVerificaveis('- [ ] Arquivo em UTF-8 sem BOM.', d.pipeline.unverifiableCriteriaPatterns)).toHaveLength(1);
    expect(criteriosNaoVerificaveis('- [ ] dotnet build passa.', d.pipeline.unverifiableCriteriaPatterns)).toHaveLength(0);
  });

  it('a seção do Planner lista os comandos do Tester e proíbe bytes/BOM/encoding; só o Planner a recebe', async () => {
    const secao = secaoCriteriosVerificaveis(['git -C X status --porcelain', 'dotnet build X.sln --no-restore']).join('\n');
    expect(secao).toContain('Critérios de aceite verificáveis');
    expect(secao).toContain('NÃO exija verificações de bytes, BOM, encoding');
    expect(secao).toContain('  - dotnet build X.sln --no-restore');
    expect(secaoCriteriosVerificaveis(undefined)).toEqual([]);

    const defaults = await loadDefaults();
    const cfg = resolveConfig(configMinima(), defaults, 'cfg.json');
    const base = { iter: 1, taskId: 'T', descricao: 'd', lane: 'claude' as const, cfg, autorizacoes: [], recentes: {}, comandosDoTester: ['git -C X status --porcelain'] };
    expect(montarHandoff({ ...base, papel: 'planner' }).texto).toContain('Critérios de aceite verificáveis');
    expect(montarHandoff({ ...base, papel: 'developer', plano: 'p' }).texto).not.toContain('Critérios de aceite verificáveis');
  });
});

describe('config: novos campos', () => {
  it('padrões: maxRepeatedFailure 2, sem tetos de chamadas nem de tier', async () => {
    const d = await loadDefaults();
    expect(d.limits.maxRepeatedFailure).toBe(2);
    expect(d.limits.maxRealCallsPerRun).toEqual({});
    expect(d.routing.maxTierByLane).toEqual({});
  });

  it('o workspace pode definir os tetos; maxRepeatedFailure=1 é recusado (0 ou >= 2)', async () => {
    const d = await loadDefaults();
    const ok = resolveConfig(
      { ...configMinima(), routing: { maxTierByLane: { claude: 2, antigravity: 1 } }, limits: { maxRealCallsPerRun: { claude: 8 }, maxRepeatedFailure: 3 } },
      d,
      'cfg.json',
    );
    expect(ok.routing.maxTierByLane).toEqual({ claude: 2, antigravity: 1 });
    expect(ok.limits.maxRealCallsPerRun).toEqual({ claude: 8 });
    expect(ok.limits.maxRepeatedFailure).toBe(3);
    expect(() => resolveConfig({ ...configMinima(), limits: { maxRepeatedFailure: 1 } }, d, 'cfg.json')).toThrow(/use 0 \(desligado\)/);
    expect(() => resolveConfig({ ...configMinima(), routing: { maxTierByLane: { claude: 9 } } }, d, 'cfg.json')).toThrow();
  });
});
