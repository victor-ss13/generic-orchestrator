export type ProviderId = 'claude' | 'antigravity';
export type Role = 'planner' | 'developer' | 'reviewer' | 'tester' | 'classifier';
/** plan = somente leitura; edit = pode editar; auto = automático (02 §1). */
export type Mode = 'plan' | 'edit' | 'auto';

/** Taxonomia de erros de provider (01 §3 e §8). */
export type ErrorKind =
  | 'quota'
  | 'rate-limit'
  | 'overloaded'
  | 'auth'
  | 'timeout'
  | 'bad-output'
  | 'bad-input'
  | 'cli-missing'
  | 'unknown';

export interface RunRequest {
  model: string;
  /** Esforço do modelo (só `agy`, nesta fase). `null`/ausente = padrão da CLI. */
  effort?: string | null;
  role: Role;
  prompt: string;
  cwd: string;
  mode: Mode;
  timeoutMs: number;
  jsonSchema?: object;
  /** Caminhos negados por regra `deny` do Claude (hardening por run, 01 §6). Só o Claude aplica. */
  negarCaminhos?: string[];
  /** Ferramentas negadas ao papel (ex.: Edit/Write para o Reviewer). Só o Claude aplica. */
  ferramentasNegadas?: string[];
  /** Regras de Bash permitidas ao papel (`permissions.allow` do --settings), ex.: `Bash(dotnet build:*)`. Só o Claude aplica. */
  permitirComandos?: string[];
  /** Regras de Bash negadas (`permissions.deny`), ex.: `git diff --output…`. Só o Claude aplica. */
  negarComandos?: string[];
  /** Pasta onde o stdout/stderr brutos são gravados. */
  rawDir: string;
  /** Prefixo dos arquivos brutos, por exemplo `iter-01-developer`. */
  rawName: string;
  /** Variáveis extras (só para testes; nunca logadas). */
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface RunError {
  kind: ErrorKind;
  message: string;
  resetAt?: string;
  /** Texto bruto do erro (mensagem da CLI, truncada): dele o orquestrador extrai o horário de reset da cota. */
  detalhe?: string;
}

/** Uma negação de permissão informada pela CLI (`permission_denials` do JSON do Claude), resumida. */
export interface NegacaoPermissao {
  tool: string;
  /** Comando ou caminho que foi negado, truncado. */
  alvo: string;
}

export interface RunResult {
  ok: boolean;
  /** Resposta final em texto (vazia em erro). */
  text: string;
  /** Saída estruturada, quando `jsonSchema` foi pedido. */
  structured?: unknown;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  usage?: RunUsage;
  /** Modelos efetivamente usados, segundo a CLI (quando ela informa). */
  modelsUsed?: string[];
  /** Negações de permissão da chamada (Claude), para diagnosticar bloqueios. Ausente quando não houve. */
  permissionDenials?: NegacaoPermissao[];
  error?: RunError;
  rawPaths: { stdout: string; stderr: string };
}

export interface Provider {
  readonly id: ProviderId;
  run(req: RunRequest): Promise<RunResult>;
}

/** Erro lançado antes de executar (entrada inválida para a CLI). */
export class ProviderInputError extends Error {
  readonly kind: ErrorKind;
  constructor(message: string, kind: ErrorKind = 'bad-input') {
    super(message);
    this.name = 'ProviderInputError';
    this.kind = kind;
  }
}
