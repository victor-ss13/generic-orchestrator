import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gerarSettingsHardening } from './hardening.js';
import { casaAlgum, compilarPadroes, PADROES_PROVISORIOS, type PadroesErro } from './padroes.js';
import { runProcess } from './process.js';
import {
  ProviderInputError,
  type ErrorKind,
  type Mode,
  type NegacaoPermissao,
  type Provider,
  type RunRequest,
  type RunResult,
} from './provider.js';
import { resultadoFalha, resultadoProcesso } from './result.js';

/**
 * Isolamento de configuração (pendência 3 do M0, critério do M3).
 * `--setting-sources project,local` deixa de carregar as configurações do usuário
 * (modelo padrão `haiku` e plugins globais). Não usa `--safe-mode`, porque ele desliga
 * CLAUDE.md, que os papéis precisam ler. ESTADO: escolhido por análise, NÃO validado
 * ainda; o teste de aceite do M3 (chamada real autorizada) decide se fica.
 */
export const ISOLAMENTO_CLAUDE = ['--setting-sources', 'project,local'] as const;

/** Mapeamento de Mode para `--permission-mode` (02 §1). */
export function modoClaude(mode: Mode): string {
  switch (mode) {
    case 'plan':
      return 'plan';
    case 'edit':
      return 'acceptEdits';
    case 'auto':
      return 'auto';
  }
}

export function argsClaude(
  req: Pick<RunRequest, 'model' | 'mode' | 'jsonSchema' | 'effort' | 'ferramentasNegadas'>,
  settingsPath?: string,
): string[] {
  if (req.effort) {
    throw new ProviderInputError('esforço (effort) não é suportado pelo Claude nesta fase; use null na escada');
  }
  // Prompt vai por stdin: `claude -p` sem argumento lê o stdin (validado no M0, C04).
  const args = [
    '-p',
    '--model',
    req.model,
    '--permission-mode',
    modoClaude(req.mode),
    '--output-format',
    'json',
    '--permission-prompts',
    'none',
    ...ISOLAMENTO_CLAUDE,
  ];
  if (req.jsonSchema) args.push('--json-schema', JSON.stringify(req.jsonSchema));
  if (settingsPath) args.push('--settings', settingsPath);
  // Lista variádica: fica por último para não engolir outras flags.
  if (req.ferramentasNegadas && req.ferramentasNegadas.length > 0) args.push('--disallowedTools', ...req.ferramentasNegadas);
  return args;
}

/** Variáveis de ambiente do Claude: sem chave de API, para usar o login do plano (M0). */
export function ambienteClaude(extra: Record<string, string> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

/** Campos do JSON do `claude -p --output-format json` (formato validado no M0). */
export interface ClaudeJson {
  is_error?: boolean;
  result?: string;
  subtype?: string;
  terminal_reason?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  modelUsage?: Record<string, unknown>;
  permission_denials?: unknown[];
  structured_output?: unknown;
}

/** Lê o objeto JSON da saída (o M0 mostrou que é um objeto único). */
export function parseClaudeJson(stdout: string): ClaudeJson | undefined {
  const texto = stdout.trim();
  if (!texto.startsWith('{')) return undefined;
  try {
    const obj = JSON.parse(texto) as unknown;
    return typeof obj === 'object' && obj !== null ? (obj as ClaudeJson) : undefined;
  } catch {
    return undefined;
  }
}

const MAX_ALVO = 200;

/**
 * Resume `permission_denials` do JSON do Claude (`{ tool_name, tool_input }`) em `{ tool, alvo }`.
 * O alvo é o comando (Bash) ou o caminho (Read/Edit/Write), truncado. Devolve `undefined` se não houve negação.
 */
export function resumirNegacoes(bruto: unknown[] | undefined): NegacaoPermissao[] | undefined {
  if (!Array.isArray(bruto) || bruto.length === 0) return undefined;
  const out: NegacaoPermissao[] = bruto.map((item) => {
    const o = (typeof item === 'object' && item !== null ? item : {}) as { tool_name?: unknown; tool_input?: unknown };
    const entrada = (typeof o.tool_input === 'object' && o.tool_input !== null ? o.tool_input : {}) as Record<string, unknown>;
    const candidato = entrada.command ?? entrada.file_path ?? entrada.path ?? entrada.pattern;
    const alvo = typeof candidato === 'string' ? candidato : JSON.stringify(o.tool_input ?? null);
    return {
      tool: typeof o.tool_name === 'string' ? o.tool_name : 'desconhecida',
      alvo: alvo.length > MAX_ALVO ? `${alvo.slice(0, MAX_ALVO)}…` : alvo,
    };
  });
  return out;
}

const PADROES_CLAUDE_PADRAO: PadroesErro = compilarPadroes(PADROES_PROVISORIOS.claude);

/**
 * Classificação de erro do Claude a partir de exit code, JSON e texto (fixtures do M0).
 * Os padrões de auth/quota/rate-limit/overloaded vêm da config (M9); sem eles, os provisórios.
 */
export function classificarErroClaude(
  input: {
    timedOut: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    json: ClaudeJson | undefined;
  },
  padroes: PadroesErro = PADROES_CLAUDE_PADRAO,
): { kind: ErrorKind; message: string; detalhe?: string } | undefined {
  if (input.timedOut) return { kind: 'timeout', message: 'tempo limite excedido' };
  const sucesso = input.exitCode === 0 && input.json !== undefined && !input.json.is_error;
  if (sucesso) return undefined;
  const texto = [input.json?.result ?? '', input.stderr, input.stdout].join('\n');
  const detalhe = texto.trim().slice(0, 500);
  if (casaAlgum(padroes.auth, texto)) {
    return { kind: 'auth', message: 'não autenticado no Claude Code (rode `claude` e faça login)', detalhe };
  }
  if (casaAlgum(padroes.quota, texto)) return { kind: 'quota', message: 'cota do Claude esgotada', detalhe };
  if (casaAlgum(padroes['rate-limit'], texto)) return { kind: 'rate-limit', message: 'limite de uso do plano atingido', detalhe };
  if (casaAlgum(padroes.overloaded, texto)) return { kind: 'overloaded', message: 'modelo sobrecarregado', detalhe };
  if (input.json === undefined) return { kind: 'bad-output', message: 'saída não é o JSON esperado' };
  if (input.json.is_error) return { kind: 'unknown', message: (input.json.result ?? 'erro desconhecido').slice(0, 300) };
  return { kind: 'unknown', message: `saída inesperada (exit ${input.exitCode})` };
}

/** `prefixo`: ver criarProviderAgy (só testes). */
export function criarProviderClaude(bin: string, prefixo: string[] = [], padroes: PadroesErro = PADROES_CLAUDE_PADRAO): Provider {
  return {
    id: 'claude',
    async run(req: RunRequest): Promise<RunResult> {
      const inicio = Date.now();
      let args: string[];
      try {
        let settingsPath: string | undefined;
        if ((req.negarCaminhos && req.negarCaminhos.length > 0) || (req.permitirComandos && req.permitirComandos.length > 0)) {
          mkdirSync(req.rawDir, { recursive: true });
          settingsPath = join(req.rawDir, `${req.rawName}.settings.json`);
          writeFileSync(settingsPath, gerarSettingsHardening(req.negarCaminhos ?? [], req.permitirComandos ?? [], req.negarComandos ?? []), 'utf8');
        }
        args = argsClaude(req, settingsPath);
      } catch (e) {
        return resultadoFalha('bad-input', (e as Error).message, inicio);
      }

      const p = await runProcess({
        bin,
        args: [...prefixo, ...args],
        cwd: req.cwd,
        stdin: req.prompt,
        timeoutMs: req.timeoutMs,
        env: ambienteClaude(req.env),
        rawDir: req.rawDir,
        rawName: req.rawName,
        ...(req.signal ? { signal: req.signal } : {}),
      });

      if (p.spawnError) {
        return resultadoFalha(p.spawnError.kind, p.spawnError.message, inicio, p.rawPaths);
      }
      if (p.aborted) {
        return resultadoProcesso(
          { exitCode: p.exitCode, signal: p.signal, timedOut: false, durationMs: p.durationMs, rawPaths: p.rawPaths },
          { kind: 'unknown', message: 'execução cancelada pelo orquestrador' },
          {},
        );
      }

      const json = parseClaudeJson(p.stdout);
      let erro = classificarErroClaude(
        {
          timedOut: p.timedOut,
          exitCode: p.exitCode,
          stdout: p.stdout,
          stderr: p.stderr,
          json,
        },
        padroes,
      );
      if (!erro && req.jsonSchema && json?.structured_output === undefined) {
        erro = { kind: 'bad-output', message: 'resposta sem structured_output' };
      }

      return resultadoProcesso(
        { exitCode: p.exitCode, signal: p.signal, timedOut: p.timedOut, durationMs: p.durationMs, rawPaths: p.rawPaths },
        erro,
        {
          text: json?.result,
          structured: req.jsonSchema ? json?.structured_output : undefined,
          modelsUsed: json?.modelUsage ? Object.keys(json.modelUsage) : undefined,
          usage: json?.total_cost_usd !== undefined ? { costUsd: json.total_cost_usd } : undefined,
          permissionDenials: resumirNegacoes(json?.permission_denials),
        },
      );
    },
  };
}
