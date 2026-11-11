import { ROTULOS, SEVERIDADES, TODOS_ROTULOS, type Severidade } from './rotulos.js';

/** Linhas fora de blocos de código (```), para que exemplos dentro de cercas não contem como resposta. */
export function linhasForaDeCodigo(texto: string): string[] {
  const saida: string[] = [];
  let dentro = false;
  for (const linha of texto.split(/\r?\n/)) {
    if (/^\s*```/.test(linha)) {
      dentro = !dentro;
      continue;
    }
    if (!dentro) saida.push(linha);
  }
  return saida;
}

export type TipoStatus = 'REVIEW' | 'TEST';
export type ValorStatus = 'APPROVED' | 'REJECTED' | 'PASSED' | 'FAILED';

export type ResultadoStatus =
  | { ok: true; valor: ValorStatus }
  | { ok: false; motivo: 'ausente' | 'ambiguo'; detalhe: string };

const VALORES_POR_TIPO: Record<TipoStatus, ValorStatus[]> = {
  REVIEW: ['APPROVED', 'REJECTED'],
  TEST: ['PASSED', 'FAILED'],
};

/**
 * Lê a linha de status exata (`REVIEW STATUS: APPROVED`, `TEST STATUS: PASSED`).
 * - Só conta fora de bloco de código e com maiúsculas exatas (minúsculas não contam).
 * - Várias ocorrências com o mesmo valor: usa a última.
 * - Ocorrências com valores diferentes são ambíguas (não se escolhe uma por sorteio de posição).
 */
export function parseStatus(texto: string, tipo: TipoStatus): ResultadoStatus {
  const valores = VALORES_POR_TIPO[tipo];
  const re = new RegExp(`^\\s*${tipo} STATUS:\\s*(${valores.join('|')})\\s*$`);
  const achados: ValorStatus[] = [];
  for (const linha of linhasForaDeCodigo(texto)) {
    const m = re.exec(linha);
    if (m?.[1]) achados.push(m[1] as ValorStatus);
  }
  if (achados.length === 0) {
    return { ok: false, motivo: 'ausente', detalhe: `linha "${tipo} STATUS: ${valores.join(' | ')}" não encontrada` };
  }
  const distintos = new Set(achados);
  if (distintos.size > 1) {
    return { ok: false, motivo: 'ambiguo', detalhe: `status conflitantes: ${[...distintos].join(', ')}` };
  }
  return { ok: true, valor: achados[achados.length - 1]! };
}

export interface Finding {
  id: string;
  severidade: Severidade;
  linha: string;
}

/** Findings no formato `[F1][BLOCKER] arquivo:linha — problema — correção`. */
export function parseFindings(texto: string): Finding[] {
  const re = new RegExp(`\\[(F\\d+)\\]\\[(${SEVERIDADES.join('|')})\\]\\s*(.*)$`);
  const saida: Finding[] = [];
  for (const linha of linhasForaDeCodigo(texto)) {
    const m = re.exec(linha);
    if (m?.[1] && m[2]) saida.push({ id: m[1], severidade: m[2] as Severidade, linha: m[3] ?? '' });
  }
  return saida;
}

/**
 * APPROVED com BLOCKER ou MAJOR listados é inconsistência (02 §7): exige reprompt.
 * Devolve a lista de findings que tornam a aprovação inválida (vazia = consistente).
 */
export function inconsistenciaAprovacao(status: ValorStatus | undefined, findings: Finding[]): Finding[] {
  if (status !== 'APPROVED') return [];
  return findings.filter((f) => f.severidade === 'BLOCKER' || f.severidade === 'MAJOR');
}

/**
 * Bloco de um relatório: do rótulo (ex.: `DEV REPORT (ITER 2)`) até o próximo rótulo ou o fim.
 * Devolve undefined se o rótulo não aparecer fora de código.
 */
export function blocoDoRotulo(texto: string, rotulo: string): string | undefined {
  const linhas = linhasForaDeCodigo(texto);
  const inicio = linhas.findIndex((l) => l.trim().startsWith(rotulo));
  if (inicio < 0) return undefined;
  const fim = linhas.findIndex((l, i) => i > inicio && TODOS_ROTULOS.some((r) => l.trim().startsWith(r)));
  return linhas.slice(inicio, fim < 0 ? undefined : fim).join('\n').trim();
}

/** Campos conhecidos do DEV REPORT (PIPELINE_RULES §6). Usados para parar a leitura de um campo. */
const CAMPOS_DEV = ['Alterados', 'Criados', 'Mudanças', 'Builds', 'Migrations', 'Snapshot EF Core', 'Findings tratados', 'Riscos/pendências'];

/** Valor de um campo `- Nome: valor` (valor pode continuar nas linhas seguintes até o próximo campo). */
export function campoDoBloco(bloco: string, nome: string): string | undefined {
  const linhas = bloco.split('\n');
  const reInicio = new RegExp(`^\\s*(?:-\\s*)?${nome.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*:\\s*(.*)$`, 'i');
  const reOutroCampo = new RegExp(`^\\s*(?:-\\s*)?(${CAMPOS_DEV.map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})\\s*:`, 'i');
  const i = linhas.findIndex((l) => reInicio.test(l));
  if (i < 0) return undefined;
  const partes = [reInicio.exec(linhas[i]!)?.[1] ?? ''];
  for (let j = i + 1; j < linhas.length; j++) {
    if (reOutroCampo.test(linhas[j]!) || TODOS_ROTULOS.some((r) => linhas[j]!.trim().startsWith(r))) break;
    partes.push(linhas[j]!);
  }
  return partes.join('\n').trim();
}

/**
 * "Nenhum", "Nenhuma.", "N/A", "—", "não há" e afins: itens que dizem que a lista é VAZIA, não caminhos.
 * Ignora pontuação e negrito nas pontas ("**Nenhum.**").
 */
export function ehMarcadorVazio(item: string): boolean {
  const limpo = item
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/^[\s.;:,!]+|[\s.;:,!]+$/g, '');
  return /^(nenhum[a]?|n\/a|n\/d|na|none|nada|[-–—]+|n[ãa]o (h[áa]|se aplica|existe|haver[áa])( nenhum[a]?)?)$/.test(limpo);
}

/** Caminhos de uma lista (vírgula ou linha com marcador). Remove crase e anotações após " — ". */
export function caminhosDeLista(valor: string): string[] {
  if (!valor) return [];
  const itens = valor
    .split(/\r?\n|,/)
    .map((s) => s.trim().replace(/^[-*]\s*/, ''))
    .map((s) => s.split(' — ')[0]!.split(' - ')[0]!.replace(/`/g, '').trim())
    .filter((s) => s.length > 0 && !ehMarcadorVazio(s));
  return [...new Set(itens)];
}

export interface DevReport {
  alterados: string[];
  criados: string[];
  /** Nome da migration criada, ou null. */
  migracao: string | null;
}

/** Extrai o que o orquestrador precisa do DEV REPORT: arquivos e migration (para scope guard e locks). */
export function parseDevReport(texto: string): DevReport | undefined {
  const bloco = blocoDoRotulo(texto, ROTULOS.devReport);
  if (!bloco) return undefined;
  const migracaoBruta = campoDoBloco(bloco, 'Migrations') ?? '';
  const migracao = /^nenhuma/i.test(migracaoBruta.trim()) || migracaoBruta.trim() === '' ? null : migracaoBruta.split(/\s\+\s|\s*\|\s*/)[0]!.trim();
  return {
    alterados: caminhosDeLista(campoDoBloco(bloco, 'Alterados') ?? ''),
    criados: caminhosDeLista(campoDoBloco(bloco, 'Criados') ?? ''),
    migracao: migracao || null,
  };
}

/** Seções numeradas do plano (configuráveis em `planSections`). */
export type SecoesPlano = {
  alterar: number;
  criar: number;
  impactoBd: number;
  criteriosAceite: number;
  estrategiaTestes: number;
  foraDeEscopo: number;
};

export type ResultadoPlano =
  | { ok: true; secoes: Record<string, string>; caminhosAlterar: string[]; caminhosCriar: string[] }
  | { ok: false; faltando: string[] };

/**
 * Lê o plano por numeração de seção (`## 3.`, `## 3)`, `### 3.`). Tolerante a espaços e a
 * variações do marcador. Cabeçalhos dentro de blocos de código são ignorados.
 */
export function extrairPlano(texto: string, secoes: SecoesPlano): ResultadoPlano {
  const faltando: string[] = [];
  if (!linhasForaDeCodigo(texto).some((l) => /^#\s*PLANO\b/.test(l.trim()))) faltando.push('título "# PLANO"');

  // Divide o texto em seções por cabeçalho numerado (fora de código).
  const porNumero = new Map<number, string[]>();
  let atual: number | undefined;
  let dentro = false;
  for (const linha of texto.split(/\r?\n/)) {
    if (/^\s*```/.test(linha)) {
      dentro = !dentro;
      if (atual !== undefined) porNumero.get(atual)!.push(linha);
      continue;
    }
    const cab = !dentro ? /^\s*#{1,3}\s*(\d+)[.)]\s*/.exec(linha) : null;
    if (cab?.[1]) {
      atual = Number(cab[1]);
      porNumero.set(atual, []);
      continue;
    }
    if (atual !== undefined) porNumero.get(atual)!.push(linha);
  }

  const obter = (n: number): string | undefined => porNumero.get(n)?.join('\n').trim();
  const mapa: Array<[keyof SecoesPlano, string]> = [
    ['alterar', 'arquivos a alterar'],
    ['criar', 'arquivos a criar'],
    ['impactoBd', 'impacto no BD'],
    ['criteriosAceite', 'critérios de aceite'],
    ['estrategiaTestes', 'estratégia de testes'],
    ['foraDeEscopo', 'fora de escopo'],
  ];
  const resultado: Record<string, string> = {};
  for (const [chave, nome] of mapa) {
    const n = secoes[chave];
    const valor = obter(n);
    if (valor === undefined) faltando.push(`seção ${n} (${nome})`);
    else resultado[chave] = valor;
  }
  if (faltando.length > 0) return { ok: false, faltando };
  return {
    ok: true,
    secoes: resultado,
    caminhosAlterar: caminhosDoPlano(resultado.alterar!),
    caminhosCriar: caminhosDoPlano(resultado.criar!),
  };
}

/** Extensões que identificam um arquivo quando o texto não tem separador de pasta (ex.: `Program.cs`). */
const EXTENSOES_CONHECIDAS = new Set([
  'cs', 'csproj', 'sln', 'slnx', 'props', 'targets', 'razor', 'cshtml', 'config', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'json', 'jsonc', 'yml', 'yaml', 'xml', 'html', 'htm', 'css', 'scss', 'less', 'sql', 'md', 'txt', 'py', 'java', 'kt',
  'go', 'rs', 'sh', 'ps1', 'bat', 'cmd', 'env', 'toml', 'ini', 'lock', 'svg', 'png',
]);

/** Um texto "parece caminho de arquivo/pasta": sem espaço nem caracteres de código, com separador de pasta ou extensão conhecida. */
function pareceCaminho(texto: string): boolean {
  const t = texto.trim();
  if (t.length === 0 || t.length > 260) return false;
  if (/\s/.test(t) || /[<>|*?"(){}[\];=!]/.test(t)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return false; // URL
  if (/^\/{2,}/.test(t)) return false; // "///" de comentário XML
  if (/^n\/[ad]$/i.test(t)) return false; // "N/A"
  if (/[\\/]/.test(t)) {
    if (!/[A-Za-z0-9_]/.test(t)) return false;
    const segmentos = t.split(/[\\/]/).filter(Boolean);
    // pasta com barra final, arquivo (ponto no último segmento) ou caminho com 2+ segmentos e 6+ caracteres (descarta "e/ou")
    return /[\\/]$/.test(t) || (segmentos[segmentos.length - 1] ?? '').includes('.') || (segmentos.length >= 2 && t.length >= 6);
  }
  const ext = /\.([A-Za-z0-9]+)$/.exec(t)?.[1]?.toLowerCase();
  return ext !== undefined && EXTENSOES_CONHECIDAS.has(ext);
}

/** Limpa pontuação nas pontas de um token de texto livre (": , ; . ( ) e crases). */
function limparToken(token: string): string {
  return token.replace(/^[\s`'"([]+|[\s`'"),;:.!]+$/g, '');
}

/** Candidatos de uma linha: trechos entre crases e, depois, os tokens separados por espaço. */
function candidatosDaLinha(linha: string): string[] {
  const entreCrases = [...linha.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  const tokens = linha.replace(/`[^`]*`/g, ' ').split(/\s+/).map(limparToken).filter((s) => s.length > 0);
  return [...entreCrases, ...tokens];
}

/**
 * Caminhos de uma seção de arquivos do plano (seções 3 e 4). Só contam caminhos de arquivo ou pasta (pendência 39):
 * sub-itens que descrevem propriedades, campos ou comentários NÃO são arquivos.
 *
 * Regras (por linha de lista, já sem o marcador `-`/`*`):
 * - nível principal (a menor indentação da seção): vale o PRIMEIRO caminho da linha, procurado primeiro entre crases e
 *   depois nas palavras (`- \`src/a.ts\`: muda`, `- src/a.ts — muda`, `- Atualizar src/a.ts`);
 * - sub-itens (mais indentados): só o termo INICIAL da linha, e só se for caminho (listagem aninhada de arquivos vale;
 *   `- \`Name\`: nome do campo` não);
 * - linha sem crases e sem espaços de descrição com vírgulas (`a.ts, b.ts`): todos os trechos que forem caminho;
 * - marcadores vazios ("Nenhum.", "N/A") e texto sem caminho não contribuem.
 */
export function caminhosDoPlano(secao: string): string[] {
  if (!secao) return [];
  const itens: Array<{ indent: number; texto: string }> = [];
  for (const bruta of secao.split(/\r?\n/)) {
    if (bruta.trim() === '') continue;
    const indent = /^\s*/.exec(bruta)![0].replace(/\t/g, '    ').length;
    const texto = bruta.trim().replace(/^[-*+]\s+/, '');
    if (ehMarcadorVazio(texto)) continue;
    itens.push({ indent, texto });
  }
  if (itens.length === 0) return [];
  const principal = Math.min(...itens.map((i) => i.indent));
  const caminhos: string[] = [];
  for (const { indent, texto } of itens) {
    if (indent === principal) {
      // lista simples separada por vírgula (sem crases): "src/a.ts, src/b.ts"
      if (!texto.includes('`') && texto.includes(',')) {
        const partes = texto.split(',').map((p) => limparToken(p.split(/\s+[—–-]\s+/)[0]!));
        if (partes.length > 1 && partes.every(pareceCaminho)) {
          caminhos.push(...partes);
          continue;
        }
      }
      const achado = candidatosDaLinha(texto).find(pareceCaminho);
      if (achado) caminhos.push(achado);
    } else {
      // sub-item: só o termo inicial da linha
      const inicial = texto.startsWith('`') ? /^`([^`]+)`/.exec(texto)?.[1]?.trim() : limparToken(texto.split(/\s+/)[0] ?? '');
      if (inicial && pareceCaminho(inicial)) caminhos.push(inicial);
    }
  }
  return [...new Set(caminhos)];
}

/**
 * Decide, pelo texto da seção de impacto no BD do PLANO, se a tarefa cria migration (M7: o lock
 * `migrations:<repo>` nasce do plano, não do `needsSchemaChange` do classificador, que deu falso positivo).
 *
 * Conservador nos dois sentidos: negações explícitas ("nenhuma migration", "sem alteração de schema",
 * "não há/requer") vencem; sem negação, qualquer menção a migration/schema/tabela/coluna conta como sim.
 * Seção vazia ou só com "nenhum/n/a/—" = não.
 */
export function planoIndicaMigration(secaoImpactoBd: string): boolean {
  const texto = linhasForaDeCodigo(secaoImpactoBd).join('\n').toLowerCase().replace(/[*_`#>]/g, ' ');
  const limpo = texto.replace(/[\s\-–—•]+/g, ' ').trim();
  if (limpo === '' || /^(nenhum[a]?|n\/a|na|n[ãa]o se aplica|n[ãa]o|sem|nada)\b[\s.,;:!]*$/.test(limpo)) return false;

  const mencao = /migration|migra[çc][ãa]o|migra[çc][õo]es|add-migration|schema|esquema|tabela|coluna|alter table|create table|snapshot|dbcontext|[íi]ndice/;
  // Cada linha é avaliada: uma linha com menção sem negação já basta para exigir o lock.
  // Negações: "nenhuma migration", "sem schema", "não há/requer/muda/afeta…" e o formato de rótulo
  // "Migration: não." / "Migration — nenhuma" e a pergunta "Migration necessária? Não." (negação logo depois de
  // dois-pontos, interrogação ou travessão).
  const negacao =
    /\b(nenhum[a]?|sem|n[ãa]o (h[áa]|haver[áa]|ser[áa]|existe|existir[áa]|requer|exige|precisa|necessita|cria|criar[áa]|altera|alterar[áa]|envolve|se aplica|mud\w*|afet\w*|impact\w*|ger\w*|ocorre\w*)|dispensa|n\/a)(?![a-zà-ú])|[:?–—]\s*(n[ãa]o|nenhum[a]?|n\/a)(?![a-zà-ú])/;
  for (const linha of texto.split('\n')) {
    const l = linha.trim();
    if (!mencao.test(l)) continue;
    if (negacao.test(l) && !/\b(?:mas|por[ée]m|exceto|entretanto)\b/.test(l)) continue;
    return true;
  }
  return false;
}

/**
 * Critérios de aceite em aberto num relatório: itens de checklist `[ ]` (fora de bloco de código).
 * Devolve o texto de cada um. `[x]` (verificado) não conta.
 */
export function criteriosEmAberto(texto: string): string[] {
  return linhasForaDeCodigo(texto)
    .map((l) => l.trim())
    .filter((l) => /^(?:[-*+]\s*)?\[ \]/.test(l))
    .map((l) => l.replace(/^(?:[-*+]\s*)?\[ \]\s*/, '').trim());
}

/** Texto do plano a partir da linha de título `# PLANO` (descarta preâmbulo de conversa do agente). */
export function cortarPlano(texto: string): string {
  const linhas = texto.split(/\r?\n/);
  let dentro = false;
  for (let i = 0; i < linhas.length; i++) {
    if (/^\s*```/.test(linhas[i]!)) dentro = !dentro;
    if (!dentro && /^#\s*PLANO\b/.test(linhas[i]!.trim())) return linhas.slice(i).join('\n').trim() + '\n';
  }
  return texto.trim() + '\n';
}
