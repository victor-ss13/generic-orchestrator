import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gitReadonly, gitReadonlyBuffer } from '../git/git.js';
import { pastaTarefa } from './state.js';

/**
 * Patch de segurança (M7, item 4). O `--mode plan` do agy NÃO impede escrita (M6, pendência 4), e o
 * orquestrador nunca desfaz nada. Antes de cada chamada de papel somente leitura, o estado das
 * worktrees da pista é salvo FORA dos repositórios, para que o usuário possa restaurá-lo à mão se o
 * scope guard acusar uma violação.
 *
 * Conteúdo de `<run>/safety/<nome>/`:
 *   - `<repo>.patch`   `git diff --binary HEAD` (alterações em arquivos rastreados, inclusive staged)
 *   - `untracked/<repo>/<caminho>`  cópia dos arquivos não rastreados pequenos
 *   - `manifest.json`  HEAD de cada repo, arquivos grandes não copiados, erros
 *   - `RESTAURAR.md`   passos manuais (o orquestrador NÃO os executa)
 */

/** Arquivos não rastreados acima disso são só listados (não copiados). */
export const LIMITE_ARQUIVO_NAO_RASTREADO = 1024 * 1024;
/** Teto de bytes copiados por patch; o excedente vira lista. */
export const LIMITE_TOTAL_NAO_RASTREADOS = 32 * 1024 * 1024;

export interface PastaParaPatch {
  repo: string;
  dir: string;
}

export interface ItemManifesto {
  repo: string;
  dir: string;
  head: string | null;
  patch: string | null;
  patchBytes: number;
  copiados: string[];
  grandes: Array<{ caminho: string; bytes: number }>;
  naoCopiados: string[];
  erro?: string;
}

export interface ManifestoPatch {
  nome: string;
  criadoEm: string;
  repos: ItemManifesto[];
}

export interface PatchSalvo {
  dir: string;
  manifesto: ManifestoPatch;
  /** Algum repo falhou: o patch não é confiável e a chamada NÃO deve prosseguir. */
  falhou: boolean;
}

/** Salva o patch de segurança das pastas e devolve a pasta criada. Nunca escreve nos repositórios. */
export async function salvarPatchDeSeguranca(args: {
  stateDir: string;
  taskId: string;
  nome: string;
  pastas: PastaParaPatch[];
}): Promise<PatchSalvo> {
  const dir = join(pastaTarefa(args.stateDir, args.taskId), 'safety', args.nome);
  await mkdir(dir, { recursive: true });
  const manifesto: ManifestoPatch = { nome: args.nome, criadoEm: new Date().toISOString(), repos: [] };
  let copiadosTotal = 0;
  let falhou = false;

  for (const { repo, dir: wt } of args.pastas) {
    const item: ItemManifesto = {
      repo,
      dir: wt,
      head: null,
      patch: null,
      patchBytes: 0,
      copiados: [],
      grandes: [],
      naoCopiados: [],
    };
    try {
      item.head = (await gitReadonly(wt, ['rev-parse', 'HEAD'])).trim() || null;
      const bytes = await gitReadonlyBuffer(wt, ['diff', '--binary', 'HEAD']);
      const arquivoPatch = `${repo}.patch`;
      await writeFile(join(dir, arquivoPatch), bytes);
      item.patch = arquivoPatch;
      item.patchBytes = bytes.length;

      const lista = (await gitReadonlyBuffer(wt, ['ls-files', '--others', '--exclude-standard', '-z']))
        .toString('utf8')
        .split('\0')
        .filter((c) => c.length > 0);
      for (const rel of lista) {
        const origem = join(wt, rel);
        let tamanho: number;
        try {
          tamanho = (await stat(origem)).size;
        } catch {
          continue; // sumiu entre a listagem e a cópia
        }
        if (tamanho > LIMITE_ARQUIVO_NAO_RASTREADO) {
          item.grandes.push({ caminho: rel, bytes: tamanho });
          continue;
        }
        if (copiadosTotal + tamanho > LIMITE_TOTAL_NAO_RASTREADOS) {
          item.naoCopiados.push(rel);
          continue;
        }
        const destino = join(dir, 'untracked', repo, rel);
        await mkdir(dirname(destino), { recursive: true });
        await copyFile(origem, destino);
        copiadosTotal += tamanho;
        item.copiados.push(rel);
      }
    } catch (e) {
      item.erro = (e as Error).message;
      falhou = true;
    }
    manifesto.repos.push(item);
  }

  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifesto, null, 2) + '\n', 'utf8');
  await writeFile(join(dir, 'RESTAURAR.md'), textoRestauracao(dir, manifesto), 'utf8');
  return { dir, manifesto, falhou };
}

/** Passos manuais de restauração. O orquestrador não executa nenhum deles (nunca escreve no git). */
export function textoRestauracao(dir: string, m: ManifestoPatch): string {
  const linhas = [
    '# Restaurar o estado anterior à chamada (manual)',
    '',
    `Este patch foi salvo em ${m.criadoEm}, ANTES de uma chamada de papel somente leitura.`,
    'O orquestrador não desfaz nada sozinho. Se o scope guard apontou violação e você quer voltar ao estado salvo,',
    'faça os passos abaixo, uma worktree por vez. **Os passos 2 e 3 descartam alterações atuais**: salve o que quiser antes (passo 1).',
    '',
  ];
  for (const r of m.repos) {
    linhas.push(`## ${r.repo}  (${r.dir})`, '');
    if (r.erro) {
      linhas.push(`Falha ao salvar este repo: ${r.erro}. Não há patch confiável.`, '');
      continue;
    }
    linhas.push(
      `HEAD no momento do patch: ${r.head ?? '(desconhecido)'}`,
      '',
      '1. (opcional) guardar o estado atual: `git diff --binary HEAD > atual.patch`',
      '2. voltar os arquivos rastreados: `git restore --source=HEAD --staged --worktree .`',
      '3. remover arquivos novos indevidos (confira com `git status` antes): `git clean -fd`',
      `4. reaplicar o estado salvo: \`git apply --binary "${join(dir, r.patch ?? `${r.repo}.patch`)}"\``,
      `5. copiar de volta os arquivos não rastreados de \`${join(dir, 'untracked', r.repo)}\` (${r.copiados.length} arquivo(s)).`,
    );
    if (r.grandes.length > 0) {
      linhas.push(`6. arquivos não rastreados GRANDES não foram copiados (${r.grandes.length}): ${r.grandes.map((g) => g.caminho).join(', ')}`);
    }
    if (r.naoCopiados.length > 0) {
      linhas.push(`   arquivos não copiados por limite total (${r.naoCopiados.length}): ${r.naoCopiados.join(', ')}`);
    }
    linhas.push('');
  }
  return linhas.join('\n');
}

/** Lê o manifesto de um patch salvo (para relatórios). */
export async function lerManifesto(dir: string): Promise<ManifestoPatch | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as ManifestoPatch;
  } catch {
    return undefined;
  }
}
