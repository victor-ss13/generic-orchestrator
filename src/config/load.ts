import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ConfigError, type ConfigIssue } from '../core/errors.js';
import { checkSemantics } from './semantic.js';
import {
  defaultsSchema,
  workspaceSchema,
  type DefaultsConfig,
  type LadderEntry,
  type ProviderId,
  type WorkspaceConfig,
} from './schema.js';

export const CONFIG_FILE = 'orchestra.config.json';

// Remove o BOM UTF-8 no início (comum em arquivos salvos pelo Windows). Construído por código para não depender do caractere literal.
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

// config/defaults.json fica na raiz do pacote. Funciona de src/config/ e de dist/config/ (mesma profundidade).
const DEFAULTS_PATH = fileURLToPath(new URL('../../config/defaults.json', import.meta.url));

export interface ResolvedRepo {
  name: string;
  shared: string;
  worktrees: Record<ProviderId, string>;
  /** Solution .NET relativa à raiz de cada worktree (opcional). */
  solution?: string;
}

/** Configuração efetiva: defaults + workspace, com caminhos absolutos. */
export interface ResolvedConfig {
  name: string;
  configPath: string;
  root: string;
  stateDir: string;
  agentCwd: string;
  bins: { claude: string; agy: string };
  repos: Record<string, ResolvedRepo>;
  access: WorkspaceConfig['access'];
  /** Branch esperada por pista (opcional), conferida antes de ocupar a pista. */
  laneBranches: WorkspaceConfig['laneBranches'];
  roles: WorkspaceConfig['roles'];
  testPathGlobs: string[];
  resources: WorkspaceConfig['resources'];
  schemaRepos: string[];
  classifierContext: string | undefined;
  ladder: LadderEntry[];
  classifier: DefaultsConfig['classifier'];
  routing: DefaultsConfig['routing'];
  pipeline: DefaultsConfig['pipeline'];
  limits: DefaultsConfig['limits'];
  retention: DefaultsConfig['retention'];
  timeouts: DefaultsConfig['timeouts'];
  quota: DefaultsConfig['quota'];
  retries: DefaultsConfig['retries'];
  planSections: DefaultsConfig['planSections'];
  errorPatterns: DefaultsConfig['errorPatterns'];
  resetAtFormats: DefaultsConfig['resetAtFormats'];
  messages: DefaultsConfig['messages'];
}

/** Sobrescreve campo a campo; valores `undefined` do workspace não apagam o default. */
function mesclar<T extends object>(base: T, sobre: { [K in keyof T]?: T[K] | undefined } | undefined): T {
  const out: T = { ...base };
  for (const chave of Object.keys(sobre ?? {}) as Array<keyof T>) {
    const valor = sobre?.[chave];
    if (valor !== undefined) out[chave] = valor as T[keyof T];
  }
  return out;
}

/** Converte erros do zod em mensagens em PT-BR com o caminho do campo. */
function zodIssues(error: { issues: ReadonlyArray<unknown> }): ConfigIssue[] {
  return error.issues.map((raw) => {
    const i = raw as {
      code: string;
      path: ReadonlyArray<PropertyKey>;
      message: string;
      expected?: string;
      values?: unknown[];
      keys?: string[];
      origin?: string;
    };
    const path = i.path.map(String).join('.');
    let message: string;
    switch (i.code) {
      case 'invalid_type':
        message = `tipo inválido (esperado: ${i.expected ?? '?'})`;
        break;
      case 'invalid_value':
        message = `valor inválido; use um de: ${(i.values ?? []).map(String).join(', ')}`;
        break;
      case 'too_small':
        message = i.origin === 'string' ? 'não pode ser vazio' : 'abaixo do mínimo permitido';
        break;
      case 'too_big':
        message = 'acima do máximo permitido';
        break;
      case 'unrecognized_keys':
        message = `chave(s) desconhecida(s): ${(i.keys ?? []).join(', ')}`;
        break;
      default:
        message = i.message;
    }
    return { path, message };
  });
}

function parseOrThrow<S extends z.ZodType>(schema: S, raw: unknown, source: string): z.output<S> {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ConfigError(zodIssues(r.error), source);
  return r.data;
}

/** Lê e valida config/defaults.json. */
export async function loadDefaults(): Promise<DefaultsConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse((await readFile(DEFAULTS_PATH, 'utf8')).replace(BOM, ''));
  } catch (e) {
    throw new ConfigError([{ path: '', message: `não foi possível ler defaults: ${(e as Error).message}` }], DEFAULTS_PATH);
  }
  return parseOrThrow(defaultsSchema, raw, DEFAULTS_PATH);
}

/**
 * Valida o workspace e produz a configuração efetiva. Função pura (não lê disco),
 * para testes com objetos em memória.
 */
export function resolveConfig(raw: unknown, defaults: DefaultsConfig, configPath: string): ResolvedConfig {
  const ws = parseOrThrow(workspaceSchema, raw, configPath);

  // Merge: seções do workspace sobrescrevem as dos defaults; `ladder` substitui inteira.
  const ladder = ws.ladder ?? defaults.ladder;
  const classifier = mesclar(defaults.classifier, ws.classifier);
  const routing = {
    defaultTier: ws.routing?.defaultTier ?? defaults.routing.defaultTier,
    escalateAfterIteration: ws.routing?.escalateAfterIteration ?? defaults.routing.escalateAfterIteration,
    floors: {
      needsSchemaChange: ws.routing?.floors?.needsSchemaChange ?? defaults.routing.floors.needsSchemaChange,
      crossRepo: ws.routing?.floors?.crossRepo ?? defaults.routing.floors.crossRepo,
    },
    maxTierByLane: { ...defaults.routing.maxTierByLane, ...ws.routing?.maxTierByLane },
  };
  const pipeline = mesclar(defaults.pipeline, ws.pipeline);
  const limits = {
    ...mesclar(defaults.limits, ws.limits),
    maxRealCallsPerRun: { ...defaults.limits.maxRealCallsPerRun, ...ws.limits?.maxRealCallsPerRun },
  };
  const retention = mesclar(defaults.retention, ws.retention);
  const timeouts = mesclar(defaults.timeouts, ws.timeouts);
  const quota = mesclar(defaults.quota, ws.quota);
  const retries = mesclar(defaults.retries, ws.retries);
  const planSections = mesclar(defaults.planSections, ws.planSections);
  // Padrões de erro: os do workspace são ACRESCENTADOS aos dos defaults (colar a mensagem real do agy basta).
  const errorPatterns = {} as DefaultsConfig['errorPatterns'];
  for (const prov of ['claude', 'antigravity'] as const) {
    const base = defaults.errorPatterns[prov];
    const extra = ws.errorPatterns?.[prov];
    errorPatterns[prov] = {
      quota: [...base.quota, ...(extra?.quota ?? [])],
      'rate-limit': [...base['rate-limit'], ...(extra?.['rate-limit'] ?? [])],
      overloaded: [...base.overloaded, ...(extra?.overloaded ?? [])],
      auth: [...base.auth, ...(extra?.auth ?? [])],
    };
  }
  // Formatos de horário de reset: os do workspace valem primeiro.
  const resetAtFormats = [...(ws.resetAtFormats ?? []), ...defaults.resetAtFormats];
  const messages = {
    auth: mesclar(defaults.messages.auth, ws.messages?.auth),
    cliMissing: mesclar(defaults.messages.cliMissing, ws.messages?.cliMissing),
  };

  const issues = checkSemantics(ws, ladder);
  if (issues.length > 0) throw new ConfigError(issues, configPath);

  const root = resolve(ws.root);
  const repos: Record<string, ResolvedRepo> = {};
  for (const [name, repo] of Object.entries(ws.repos)) {
    repos[name] = {
      name,
      shared: resolve(root, repo.shared),
      worktrees: {
        claude: resolve(root, repo.worktrees.claude),
        antigravity: resolve(root, repo.worktrees.antigravity),
      },
      ...(repo.solution ? { solution: repo.solution } : {}),
    };
  }

  return {
    name: ws.name,
    configPath,
    root,
    stateDir: resolve(root, ws.stateDir),
    agentCwd: resolve(root, ws.agentCwd),
    bins: { claude: ws.bins.claude, agy: ws.bins.agy },
    repos,
    access: ws.access,
    laneBranches: ws.laneBranches,
    roles: ws.roles,
    testPathGlobs: ws.testPathGlobs,
    resources: ws.resources,
    schemaRepos: ws.schemaRepos,
    classifierContext: ws.classifierContext,
    ladder,
    classifier,
    routing,
    pipeline,
    limits,
    retention,
    timeouts,
    quota,
    retries,
    planSections,
    errorPatterns,
    resetAtFormats,
    messages,
  };
}

/** Lê `<workspaceDir>/orchestra.config.json`, valida e resolve. */
export async function loadConfig(workspaceDir: string): Promise<ResolvedConfig> {
  const configPath = resolve(workspaceDir, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(configPath, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const message =
      code === 'ENOENT'
        ? `arquivo não encontrado (rode "orchestra init" nesta pasta)`
        : `não foi possível ler o arquivo: ${(e as Error).message}`;
    throw new ConfigError([{ path: '', message }], configPath);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(BOM, ''));
  } catch (e) {
    throw new ConfigError([{ path: '', message: `JSON inválido: ${(e as Error).message}` }], configPath);
  }

  const defaults = await loadDefaults();
  return resolveConfig(raw, defaults, configPath);
}
