import { describe, expect, it } from 'vitest';
import {
  blocoDoRotulo,
  caminhosDeLista,
  extrairPlano,
  inconsistenciaAprovacao,
  parseDevReport,
  parseFindings,
  parseStatus,
  type SecoesPlano,
} from '../../src/core/parsers.js';

// Fixtures SINTÉTICAS e genéricas (nenhum texto dos arquivos de regras do workspace).
const SECOES: SecoesPlano = {
  alterar: 3,
  criar: 4,
  impactoBd: 5,
  criteriosAceite: 8,
  estrategiaTestes: 9,
  foraDeEscopo: 10,
};

const PLANO_VALIDO = `# PLANO — exemplo sintético
## 1. Objetivo
- entregar algo
## 2. Diagnóstico
- estado atual
## 3. Arquivos a ALTERAR
- src/a.ts — ajusta a função
## 4. Arquivos a CRIAR
- src/b.ts — novo módulo
## 5. Impacto no BD
- nenhum
## 6. Impacto na API
- nenhum
## 7. Regras de negócio
- nenhuma
## 8. Critérios de aceite
- [ ] critério um
## 9. Estratégia de testes
- unitários
## 10. Fora de escopo
- nada extra`;

describe('parseStatus (linha exata, fora de código, última ocorrência)', () => {
  it('lê APPROVED da linha exata', () => {
    expect(parseStatus('texto\nREVIEW STATUS: APPROVED\n', 'REVIEW')).toEqual({ ok: true, valor: 'APPROVED' });
  });

  it('lê PASSED da linha exata do Tester', () => {
    expect(parseStatus('TEST STATUS: PASSED', 'TEST')).toEqual({ ok: true, valor: 'PASSED' });
  });

  it('status duplicado com o mesmo valor: usa a última ocorrência', () => {
    expect(parseStatus('REVIEW STATUS: REJECTED\n...\nREVIEW STATUS: REJECTED', 'REVIEW')).toEqual({
      ok: true,
      valor: 'REJECTED',
    });
  });

  it('status duplicado com valores diferentes é ambíguo (não escolhe por posição)', () => {
    const r = parseStatus('REVIEW STATUS: APPROVED\nREVIEW STATUS: REJECTED', 'REVIEW');
    expect(r).toMatchObject({ ok: false, motivo: 'ambiguo' });
  });

  it('status ausente é reportado como ausente', () => {
    expect(parseStatus('apenas um texto sem a linha', 'REVIEW')).toMatchObject({ ok: false, motivo: 'ausente' });
  });

  it('minúsculas não contam (linha exata, em maiúsculas)', () => {
    expect(parseStatus('review status: approved', 'REVIEW')).toMatchObject({ ok: false, motivo: 'ausente' });
  });

  it('status dentro de bloco de código é ignorado', () => {
    const texto = 'Exemplo:\n```\nREVIEW STATUS: APPROVED\n```\nsem status real';
    expect(parseStatus(texto, 'REVIEW')).toMatchObject({ ok: false, motivo: 'ausente' });
  });

  it('status real fora do código conta, mesmo com exemplo dentro de código', () => {
    const texto = '```\nREVIEW STATUS: APPROVED\n```\nREVIEW STATUS: REJECTED';
    expect(parseStatus(texto, 'REVIEW')).toEqual({ ok: true, valor: 'REJECTED' });
  });

  it('linha com texto extra após o valor não é a linha exata', () => {
    expect(parseStatus('REVIEW STATUS: APPROVED (com ressalvas)', 'REVIEW')).toMatchObject({ ok: false, motivo: 'ausente' });
  });
});

describe('findings e consistência de APPROVED', () => {
  const texto = `- [F1][BLOCKER] a.ts:10 — problema — corrigir
- [F2][MAJOR] b.ts:3 — outro — corrigir
- [F3][MINOR] c.ts:1 — leve — opcional
- [F4][NIT] d.ts:2 — detalhe — opcional`;

  it('extrai id e severidade de cada finding', () => {
    expect(parseFindings(texto).map((f) => `${f.id}:${f.severidade}`)).toEqual(['F1:BLOCKER', 'F2:MAJOR', 'F3:MINOR', 'F4:NIT']);
  });

  it('APPROVED com BLOCKER ou MAJOR listados é inconsistente', () => {
    const inc = inconsistenciaAprovacao('APPROVED', parseFindings(texto));
    expect(inc.map((f) => f.id)).toEqual(['F1', 'F2']);
  });

  it('APPROVED só com MINOR/NIT é consistente; REJECTED nunca é inconsistente', () => {
    expect(inconsistenciaAprovacao('APPROVED', parseFindings('[F3][MINOR] x — y — z'))).toEqual([]);
    expect(inconsistenciaAprovacao('REJECTED', parseFindings(texto))).toEqual([]);
  });
});

describe('blocos de relatório (fixtures sintéticas)', () => {
  const DEV = `DEV REPORT (ITER 1)
- Alterados: src/a.ts, src/b.ts
- Criados: \`src/novo.ts\` — módulo novo
- Mudanças: src/a.ts — ajuste
- Builds: build OK; lint n/a
- Migrations: nenhuma
- Snapshot EF Core: n/a
- Findings tratados: F1
- Riscos/pendências: nenhum

REVIEW REPORT (ITER 1)
REVIEW STATUS: APPROVED`;

  it('isola o bloco do DEV REPORT até o próximo rótulo', () => {
    const bloco = blocoDoRotulo(DEV, 'DEV REPORT');
    expect(bloco).toContain('Riscos/pendências');
    expect(bloco).not.toContain('REVIEW REPORT');
  });

  it('extrai arquivos alterados e criados (sem crases) e migration nula', () => {
    const r = parseDevReport(DEV);
    expect(r).toEqual({ alterados: ['src/a.ts', 'src/b.ts'], criados: ['src/novo.ts'], migracao: null });
  });

  it('extrai o nome da migration quando houver', () => {
    const r = parseDevReport(DEV.replace('Migrations: nenhuma', 'Migrations: MigracaoExemplo + script SQL gerado'));
    expect(r?.migracao).toBe('MigracaoExemplo');
  });

  it('relatório ausente devolve undefined', () => {
    expect(parseDevReport('sem relatório')).toBeUndefined();
  });

  it('caminhosDeLista aceita vírgula e marcador, e remove anotações', () => {
    expect(caminhosDeLista('- a/x.ts — muda\n- b/y.ts')).toEqual(['a/x.ts', 'b/y.ts']);
    expect(caminhosDeLista('nenhum')).toEqual([]);
  });
});

describe('plano: numeração configurável e tolerante', () => {
  it('plano válido: todas as seções obrigatórias e caminhos das seções 3 e 4', () => {
    const r = extrairPlano(PLANO_VALIDO, SECOES);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.caminhosAlterar).toEqual(['src/a.ts']);
      expect(r.caminhosCriar).toEqual(['src/b.ts']);
    }
  });

  it('seção faltando é listada', () => {
    const semOito = PLANO_VALIDO.replace(/## 8\. Critérios de aceite[\s\S]*?(?=## 9\.)/, '');
    const r = extrairPlano(semOito, SECOES);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.faltando.join(' ')).toContain('seção 8');
  });

  it('título PLANO ausente é reportado', () => {
    const r = extrairPlano(PLANO_VALIDO.replace('# PLANO', '# Outro'), SECOES);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.faltando).toContain('título "# PLANO"');
  });

  it('aceita marcadores tolerantes ("## 3)" e "### 3.")', () => {
    const variado = PLANO_VALIDO.replace('## 3. Arquivos', '### 3) Arquivos').replace('## 4. Arquivos', '## 4) Arquivos');
    const r = extrairPlano(variado, SECOES);
    expect(r.ok).toBe(true);
  });

  it('cabeçalho dentro de bloco de código não conta como seção', () => {
    const comCodigo = PLANO_VALIDO.replace('- nenhum\n## 6.', '```\n## 5. falso\n```\n- nenhum\n## 6.');
    const r = extrairPlano(comCodigo, SECOES);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.secoes.impactoBd).toContain('nenhum');
  });

  it('numeração configurável: a seção de migrations pode ser outra', () => {
    const r = extrairPlano(PLANO_VALIDO, { ...SECOES, impactoBd: 7 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.secoes.impactoBd).toContain('nenhuma');
  });
});
