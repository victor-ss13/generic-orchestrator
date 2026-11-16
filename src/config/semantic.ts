import { isAbsolute, resolve } from 'node:path';
import type { ConfigIssue } from '../core/errors.js';
import { EFFORT_RANK, PROVIDERS, type LadderEntry, type WorkspaceConfig } from './schema.js';
import { isInside, segments } from './paths.js';

const TIERS = [1, 2, 3, 4, 5, 6, 7] as const;
const IS_WIN = process.platform === 'win32';
const norm = (p: string): string => (IS_WIN ? p.toLowerCase() : p);

/**
 * Regras que o zod não expressa (02 §3). Não toca no sistema de arquivos:
 * valida apenas a forma da configuração, para ser testável sem repositórios reais.
 */
export function checkSemantics(ws: WorkspaceConfig, ladder: LadderEntry[]): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const add = (path: string, message: string): void => {
    issues.push({ path, message });
  };

  if (!isAbsolute(ws.root)) {
    add('root', `deve ser um caminho absoluto (recebido: "${ws.root}")`);
  }
  const root = resolve(ws.root);

  // Escada: exatamente um degrau por tier, de 1 a 7.
  for (const t of TIERS) {
    const n = ladder.filter((e) => e.tier === t).length;
    if (n === 0) add('ladder', `tier ${t} ausente (a escada tem 7 degraus, um por tier)`);
    if (n > 1) add('ladder', `tier ${t} duplicado (${n} ocorrências)`);
  }
  ladder.forEach((e, i) => {
    if (e.maxEffort && e.effort && EFFORT_RANK[e.maxEffort] < EFFORT_RANK[e.effort]) {
      add(`ladder[${i}]`, `maxEffort "${e.maxEffort}" é menor que effort "${e.effort}"`);
    }
  });

  // Repos: caminhos dentro de root, sufixos de pista e unicidade.
  type Gerenciado = { path: string; label: string };
  const gerenciados: Gerenciado[] = [];

  for (const [name, repo] of Object.entries(ws.repos)) {
    const base = `repos.${name}`;

    const shared = resolve(root, repo.shared);
    if (!isInside(root, shared)) add(`${base}.shared`, `caminho fora de root: ${shared}`);
    if (segments(repo.shared).some((s) => /-(claude|antigravity)$/.test(s))) {
      add(`${base}.shared`, 'checkout compartilhado não deve ter sufixo de pista (-claude ou -antigravity)');
    }
    gerenciados.push({ path: shared, label: `${base}.shared` });

    if (repo.solution !== undefined) {
      const partes = repo.solution.split(/[\\/]+/);
      if (/^([A-Za-z]:|[\\/])/.test(repo.solution) || partes.includes('..') || !/\.slnx?$/i.test(repo.solution)) {
        add(`${base}.solution`, 'deve ser um caminho relativo à worktree (sem ".."), terminado em .sln ou .slnx');
      }
    }

    for (const provider of PROVIDERS) {
      const caminho = repo.worktrees[provider];
      const campo = `${base}.worktrees.${provider}`;
      const wt = resolve(root, caminho);
      if (!isInside(root, wt)) add(campo, `caminho fora de root: ${wt}`);

      const proprio = `-${provider}`;
      const oposto = `-${PROVIDERS.find((p) => p !== provider)}`;
      const partes = segments(caminho);
      if (!partes.some((s) => s.endsWith(proprio))) {
        add(campo, `a pasta deve ter o sufixo "${proprio}" em algum segmento do caminho`);
      }
      // Qualquer segmento que contenha o sufixo oposto (ex.: "app-antigravity-claude" na pista claude).
      if (partes.some((s) => s.includes(oposto))) {
        add(campo, `contém sufixo da pista oposta ("${oposto}"), proibido para esta pista`);
      }
      gerenciados.push({ path: wt, label: campo });
    }
  }

  const vistos = new Map<string, string>();
  for (const g of gerenciados) {
    const chave = norm(resolve(g.path));
    const anterior = vistos.get(chave);
    if (anterior) add(g.label, `mesmo caminho de ${anterior}: ${g.path}`);
    else vistos.set(chave, g.label);
  }

  // Estado e cwd dos agentes: dentro de root, e nunca dentro de repositório gerenciado.
  const stateDir = resolve(root, ws.stateDir);
  if (!isInside(root, stateDir)) add('stateDir', `deve ficar dentro de root (recebido: ${stateDir})`);
  for (const g of gerenciados) {
    if (isInside(g.path, stateDir)) {
      add('stateDir', `está dentro de ${g.label}; nada pode ser escrito dentro de repositórios gerenciados`);
    }
    if (isInside(stateDir, g.path)) add(g.label, 'repositório gerenciado não pode estar dentro de stateDir');
  }

  const agentCwd = resolve(root, ws.agentCwd);
  if (!isInside(root, agentCwd)) add('agentCwd', `deve ficar dentro de root (recebido: ${agentCwd})`);

  for (const r of ws.schemaRepos) {
    if (!(r in ws.repos)) add('schemaRepos', `repositório desconhecido: "${r}"`);
  }

  return issues;
}
