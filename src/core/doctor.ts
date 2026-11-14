import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { gitReadonly } from '../git/git.js';
import { resolveBinary } from '../providers/bin.js';
import { buildCommand } from '../providers/process.js';
import type { ResolvedConfig } from '../config/load.js';
import { PROVIDERS, type ProviderId } from '../config/schema.js';

export type Nivel = 'ok' | 'aviso' | 'erro';

export interface Verificacao {
  nivel: Nivel;
  titulo: string;
  detalhe?: string;
}

/**
 * Executa `<bin> --version` e devolve a primeira linha da saída. Usa a mesma montagem de comando das chamadas reais
 * (`buildCommand`): executáveis rodam direto e shims `.cmd`/`.bat` (instalação via npm no Windows) passam pelo cmd.exe;
 * sem isso o Node recusa o shim com `spawn EINVAL`.
 */
export async function versaoDoBinario(caminho: string, timeoutMs = 20_000): Promise<string> {
  const linha = await buildCommand(caminho, ['--version']);
  return new Promise((resolve, reject) => {
    execFile(
      linha.file,
      linha.args,
      { timeout: timeoutMs, windowsHide: true, windowsVerbatimArguments: linha.windowsVerbatimArguments },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr.trim() || err.message));
        else resolve(stdout.trim().split(/\r?\n/)[0] ?? '');
      },
    );
  });
}

async function existeDiretorio(caminho: string): Promise<boolean> {
  try {
    return (await stat(caminho)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Checagens somente leitura do workspace.
 *
 * D7 (estrito): pastas compartilhadas (sem sufixo) não recebem nenhuma chamada git, nem leitura.
 * Só se verifica se a pasta existe. Worktrees de pista são lidas com git somente-leitura.
 * Nada é criado nem alterado: o doctor não cria stateDir nem worktrees.
 *
 * Com `lane` (pendência 13), só a pista pedida é verificada: o binário dela e as worktrees dela; nada da pista oposta é
 * lido nem listado (isolamento entre pistas durante uma execução real).
 */
export async function runDoctor(
  cfg: ResolvedConfig,
  opts: { versao?: (caminho: string) => Promise<string>; lane?: ProviderId } = {},
): Promise<Verificacao[]> {
  const versao = opts.versao ?? versaoDoBinario;
  const pistas: readonly ProviderId[] = opts.lane ? [opts.lane] : PROVIDERS;
  const out: Verificacao[] = [];

  // 1. Binários das CLIs
  const rotulos: Record<(typeof PROVIDERS)[number], string> = { claude: 'Claude Code', antigravity: 'Antigravity (agy)' };
  for (const provider of pistas) {
    const bin = provider === 'claude' ? cfg.bins.claude : cfg.bins.agy;
    const titulo = `${rotulos[provider]}: binário "${bin}"`;
    const resolvido = await resolveBinary(bin);
    if (!resolvido) {
      out.push({ nivel: 'erro', titulo, detalhe: 'não encontrado no PATH' });
      continue;
    }
    if (resolvido.isCmdShim) {
      out.push({
        nivel: 'aviso',
        titulo,
        detalhe: `resolvido para shim ${resolvido.path}; a execução passa pelo cmd.exe`,
      });
    }
    try {
      const v = await versao(resolvido.path);
      out.push({ nivel: 'ok', titulo, detalhe: v });
    } catch (e) {
      out.push({ nivel: 'erro', titulo, detalhe: `--version falhou: ${(e as Error).message}` });
    }
  }

  // 2. Raiz e estado
  out.push(
    (await existeDiretorio(cfg.root))
      ? { nivel: 'ok', titulo: `root: ${cfg.root}` }
      : { nivel: 'erro', titulo: `root: ${cfg.root}`, detalhe: 'pasta não existe' },
  );
  out.push(
    (await existeDiretorio(cfg.stateDir))
      ? { nivel: 'ok', titulo: `stateDir: ${cfg.stateDir}` }
      : { nivel: 'aviso', titulo: `stateDir: ${cfg.stateDir}`, detalhe: 'ainda não existe (será criado na primeira execução)' },
  );

  // 3. Repositórios
  for (const repo of Object.values(cfg.repos)) {
    const sharedOk = await existeDiretorio(repo.shared);
    out.push(
      sharedOk
        ? {
            nivel: 'ok',
            titulo: `${repo.name}: checkout compartilhado presente`,
            detalhe: 'não lido pelo git (D7: sem autorização explícita)',
          }
        : { nivel: 'erro', titulo: `${repo.name}: checkout compartilhado`, detalhe: `não encontrado: ${repo.shared}` },
    );

    for (const provider of pistas) {
      const wt = repo.worktrees[provider];
      const titulo = `${repo.name}: worktree ${provider}`;
      if (!(await existeDiretorio(wt))) {
        out.push({
          nivel: 'erro',
          titulo,
          detalhe: `ausente: ${wt} (crie com "git worktree add"; o orquestrador não cria worktrees)`,
        });
        continue;
      }
      try {
        const dentro = (await gitReadonly(wt, ['rev-parse', '--is-inside-work-tree'])).trim();
        if (dentro !== 'true') {
          out.push({ nivel: 'erro', titulo, detalhe: `não é um worktree git: ${wt}` });
          continue;
        }
        const alteracoes = (await gitReadonly(wt, ['status', '--porcelain'])).split(/\r?\n/).filter((l) => l.trim() !== '');
        out.push(
          alteracoes.length === 0
            ? { nivel: 'ok', titulo, detalhe: 'limpa' }
            : {
                nivel: 'aviso',
                titulo,
                detalhe: `suja: ${alteracoes.length} alteração(ões); a pista só aceita worktree limpa ou liberação (D10)`,
              },
        );
      } catch (e) {
        out.push({ nivel: 'erro', titulo, detalhe: (e as Error).message });
      }
    }
  }

  return out;
}
