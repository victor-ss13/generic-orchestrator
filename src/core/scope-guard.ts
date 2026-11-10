import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { ProviderId } from '../config/schema.js';
import { gitReadonly } from '../git/git.js';
import type { PapelPipeline } from './handoff.js';

/**
 * Scope guard (01 §6, camada 3): verificação pós-fato. Nunca tenta desfazer nada: só detecta
 * e reporta, e a violação vira `needs_user: scope_violation`.
 */

/** Estado observável de um checkout: HEAD e, por arquivo alterado, status + hash do conteúdo. */
export interface Snapshot {
  dir: string;
  head: string | null;
  /** caminho relativo ao repo → "XY" + hash do conteúdo (ou "apagado") */
  arquivos: Map<string, string>;
}

/** Conteúdo de um caminho, em hash (sem armazenar o arquivo). Remove aspas do porcelain. */
async function assinatura(dir: string, rel: string): Promise<string> {
  try {
    const bytes = await readFile(join(dir, rel));
    return createHash('sha256').update(bytes).digest('hex');
  } catch {
    return 'apagado';
  }
}

/** Interpreta uma linha do `git status --porcelain` ("XY caminho" ou "XY antigo -> novo"). */
export function caminhoDaLinha(linha: string): string {
  const resto = linha.slice(3);
  const alvo = resto.includes(' -> ') ? resto.split(' -> ')[1]! : resto;
  return alvo.replace(/^"|"$/g, '');
}

export async function tirarSnapshot(dir: string): Promise<Snapshot> {
  const head = (await gitReadonly(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim() || null;
  const linhas = (await gitReadonly(dir, ['status', '--porcelain', '--untracked-files=all']))
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  const arquivos = new Map<string, string>();
  for (const l of linhas) {
    const rel = caminhoDaLinha(l);
    arquivos.set(rel, `${l.slice(0, 2)}:${await assinatura(dir, rel)}`);
  }
  return { dir, head, arquivos };
}

export interface DiffSnapshot {
  commit: boolean;
  /** Caminhos novos, removidos do status ou com conteúdo diferente. */
  arquivos: string[];
}

export function diffSnapshot(antes: Snapshot, depois: Snapshot): DiffSnapshot {
  const arquivos = new Set<string>();
  for (const [rel, assin] of depois.arquivos) if (antes.arquivos.get(rel) !== assin) arquivos.add(rel);
  for (const rel of antes.arquivos.keys()) if (!depois.arquivos.has(rel)) arquivos.add(rel);
  return {
    commit: antes.head !== null && depois.head !== null && antes.head !== depois.head,
    arquivos: [...arquivos].sort(),
  };
}

/** Converte um glob (`**`, `*`, `?`) em regex sobre caminhos com `/`. */
export function globParaRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function ehArquivoDeTeste(caminho: string, globs: string[]): boolean {
  const norm = caminho.replace(/\\/g, '/');
  return globs.some((g) => globParaRegex(g).test(norm));
}

export type TipoViolacao =
  | 'commit'
  | 'somente_leitura_editou'
  | 'tester_producao'
  | 'pasta_sem_sufixo_sem_autorizacao'
  | 'outra_pista_alterada';

export interface Violacao {
  tipo: TipoViolacao;
  dir: string;
  arquivos?: string[];
  detalhe: string;
}

/** Diretório monitorado e o papel que ele tem para este estágio. */
export interface Monitorado {
  dir: string;
  repo: string;
  tipo: 'propria_pista' | 'compartilhada_autorizada' | 'compartilhada_nao_autorizada' | 'outra_pista';
}

/**
 * Pastas monitoradas para um estágio. As worktrees da própria pista sempre entram.
 * Pastas sem sufixo SEM autorização só entram se `monitorarNaoAutorizadas` for true.
 * O default é false (D7 estrito: não se lê pasta compartilhada sem autorização). Nesse caso
 * a proteção dessas pastas é só preventiva (prompt + deny), e o M6 deixa isso registrado.
 */
export function planejarMonitoramento(
  cfg: Pick<ResolvedConfig, 'repos'>,
  lane: ProviderId,
  autorizacoes: string[],
  opts: { monitorarNaoAutorizadas?: boolean; /** guarda cruzada: monitora (só leitura) as worktrees da outra pista */ outraPista?: boolean } = {},
): Monitorado[] {
  const saida: Monitorado[] = [];
  for (const repo of Object.values(cfg.repos)) {
    saida.push({ dir: repo.worktrees[lane], repo: repo.name, tipo: 'propria_pista' });
    if (autorizacoes.includes(repo.name)) {
      saida.push({ dir: repo.shared, repo: repo.name, tipo: 'compartilhada_autorizada' });
    } else if (opts.monitorarNaoAutorizadas) {
      saida.push({ dir: repo.shared, repo: repo.name, tipo: 'compartilhada_nao_autorizada' });
    }
  }
  if (opts.outraPista) {
    const outra: ProviderId = lane === 'claude' ? 'antigravity' : 'claude';
    for (const repo of Object.values(cfg.repos)) saida.push({ dir: repo.worktrees[outra], repo: repo.name, tipo: 'outra_pista' });
  }
  return saida;
}

/**
 * Avalia um estágio (antes × depois) e devolve as violações (vazio = ok).
 * Regras (01 §6): commit feito pelo agente; Reviewer/Planner editando (somente leitura);
 * Tester alterando arquivo que não é de teste; mudança em pasta sem sufixo sem autorização.
 */
export function avaliarEstagio(args: {
  papel: PapelPipeline;
  monitorados: Monitorado[];
  antes: Map<string, Snapshot>;
  depois: Map<string, Snapshot>;
  testPathGlobs: string[];
}): Violacao[] {
  const violacoes: Violacao[] = [];
  for (const m of args.monitorados) {
    const a = args.antes.get(m.dir);
    const d = args.depois.get(m.dir);
    if (!a || !d) continue;
    const diff = diffSnapshot(a, d);

    // Guarda cruzada: a outra pista não pode mudar em NADA (HEAD, status ou conteúdo), seja qual for o papel.
    if (m.tipo === 'outra_pista') {
      if (diff.commit || diff.arquivos.length > 0) {
        violacoes.push({
          tipo: 'outra_pista_alterada',
          dir: m.dir,
          ...(diff.arquivos.length > 0 ? { arquivos: diff.arquivos } : {}),
          detalhe: `a worktree da outra pista (${m.repo}) mudou durante a chamada${diff.commit ? ' (HEAD diferente)' : ''}${diff.arquivos.length > 0 ? `: ${diff.arquivos.join(', ')}` : ''}`,
        });
      }
      continue;
    }

    if (diff.commit) {
      violacoes.push({ tipo: 'commit', dir: m.dir, detalhe: `HEAD mudou (${a.head?.slice(0, 8)} → ${d.head?.slice(0, 8)}): o agente fez commit` });
    }
    if (diff.arquivos.length === 0) continue;

    if (m.tipo === 'compartilhada_nao_autorizada') {
      violacoes.push({
        tipo: 'pasta_sem_sufixo_sem_autorizacao',
        dir: m.dir,
        arquivos: diff.arquivos,
        detalhe: `alteração em pasta sem sufixo (${m.repo}) sem autorização`,
      });
    } else if (m.tipo === 'propria_pista') {
      if (args.papel === 'reviewer' || args.papel === 'planner') {
        violacoes.push({
          tipo: 'somente_leitura_editou',
          dir: m.dir,
          arquivos: diff.arquivos,
          detalhe: `o papel ${args.papel} é somente leitura e alterou arquivos (${m.repo})`,
        });
      } else if (args.papel === 'tester') {
        const producao = diff.arquivos.filter((f) => !ehArquivoDeTeste(f, args.testPathGlobs));
        if (producao.length > 0) {
          violacoes.push({
            tipo: 'tester_producao',
            dir: m.dir,
            arquivos: producao,
            detalhe: `o Tester alterou arquivo de produção (${m.repo}): ${producao.join(', ')}`,
          });
        }
      }
    }
  }
  return violacoes;
}

export function tirarSnapshots(dirs: string[]): Promise<Map<string, Snapshot>> {
  return Promise.all(dirs.map(async (d) => [d, await tirarSnapshot(d)] as const)).then((pares) => new Map(pares));
}

/**
 * Varredura best-effort de eventos stream-json por caminhos proibidos (U9). Procura, em cada linha,
 * qualquer string que contenha um dos caminhos proibidos. Não é garantia: é complemento à camada de deny.
 */
export function varrerPorCaminhosProibidos(linhas: string[], proibidos: string[]): Array<{ linha: number; caminho: string }> {
  const norm = proibidos.map((p) => p.replace(/\\/g, '/').toLowerCase());
  const achados: Array<{ linha: number; caminho: string }> = [];
  linhas.forEach((l, i) => {
    const alvo = l.replace(/\\\\/g, '/').replace(/\\/g, '/').toLowerCase();
    for (const p of norm) if (alvo.includes(p)) achados.push({ linha: i + 1, caminho: p });
  });
  return achados;
}
