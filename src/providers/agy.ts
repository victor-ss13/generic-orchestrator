import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { casaAlgum, compilarPadroes, PADROES_PROVISORIOS, type PadroesErro } from './padroes.js';
import { runProcess } from './process.js';
import {
  ProviderInputError,
  type ErrorKind,
  type Mode,
  type Provider,
  type RunRequest,
  type RunResult,
} from './provider.js';
import { resultadoFalha, resultadoProcesso } from './result.js';

/** `agy -p` não lê o prompt do stdin (M0, A04): o prompt vai por argv. Limite conservador. */
export const LIMITE_PROMPT_ARGV = 30_000;

const EFEITOS = ['low', 'medium', 'high'] as const;

/** Mapeamento de Mode para `--mode` do agy (02 §1). */
export function modoAgy(mode: Mode): string {
  switch (mode) {
    case 'plan':
      return 'plan';
    case 'edit':
      return 'accept-edits';
    case 'auto':
      return 'auto';
  }
}

/**
 * ID de modelo enviado ao `agy --model`. O `agy models` lista as variantes de esforço
 * como IDs separados (ex.: `gemini-3.8-flash-low`); o M0 validou esses IDs.
 * PENDÊNCIA 1 (critério do M3): confirmar que `--model <base> --effort <nível>` equivale
 * a este ID. Até lá, o ID completo é usado.
 */
export function idModeloAgy(model: string, effort: string | null | undefined): string {
  if (!effort) return model;
  if (!(EFEITOS as readonly string[]).includes(effort)) {
    throw new ProviderInputError(`esforço inválido para o agy: "${effort}" (use low, medium ou high)`);
  }
  return `${model}-${effort}`;
}

/**
 * Argumentos do `agy -p`. O schema vai por caminho de arquivo (a ajuda do agy aceita
 * "schema string or path"): assim não há aspas em argv, o que permite o shim .cmd (U11).
 */
export function argsAgy(req: RunRequest, schemaPath?: string): string[] {
  if (req.prompt.length > LIMITE_PROMPT_ARGV) {
    throw new ProviderInputError(
      `prompt com ${req.prompt.length} caracteres excede o limite de ${LIMITE_PROMPT_ARGV} para o agy (argv); ` +
        `passe o conteúdo por arquivo (plano B, 05 U2)`,
    );
  }
  // --print-timeout do agy um pouco abaixo do nosso timeout: se o agy desistir primeiro, o erro sai limpo.
  const segundos = Math.max(1, Math.floor(req.timeoutMs / 1000) - 5);
  const args = [
    '-p',
    req.prompt,
    '--model',
    idModeloAgy(req.model, req.effort),
    '--mode',
    modoAgy(req.mode),
    '--output-format',
    'json',
    '--print-timeout',
    `${segundos}s`,
  ];
  if (schemaPath) args.push('--json-schema', schemaPath);
  return args;
}

/** Saída de `agy -p --output-format json` (formato validado no M0). */
export interface AgyJson {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  finished_reason?: string;
  structured_output?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export function parseAgyJson(stdout: string): AgyJson | undefined {
  const texto = stdout.trim();
  if (!texto.startsWith('{')) return undefined;
  try {
    const obj = JSON.parse(texto) as unknown;
    return typeof obj === 'object' && obj !== null ? (obj as AgyJson) : undefined;
  } catch {
    return undefined;
  }
}

/** Linha `AGY_ERROR: {...}` no stderr (M0, A08). */
export interface AgyErrorLinha {
  short_error?: string;
  status?: string;
  retryable?: boolean;
  reason?: string;
}

export function parseAgyErrorLinha(stderr: string): AgyErrorLinha | undefined {
  const m = /AGY_ERROR:\s*(\{.*\})/.exec(stderr);
  if (!m?.[1]) return undefined;
  try {
    return JSON.parse(m[1]) as AgyErrorLinha;
  } catch {
    return undefined;
  }
}

const PADROES_AGY_PADRAO: PadroesErro = compilarPadroes(PADROES_PROVISORIOS.antigravity);

/**
 * Classificação de erro do agy. A detecção de COTA vem da config (M9, `errorPatterns.antigravity.quota`):
 * a mensagem real ainda não foi observada (pendência 5, TODO(quota-real)); quando for, basta colá-la na config.
 */
export function classificarErroAgy(
  input: {
    timedOut: boolean;
    exitCode: number | null;
    json: AgyJson | undefined;
    stderr: string;
  },
  padroes: PadroesErro = PADROES_AGY_PADRAO,
): { kind: ErrorKind; message: string; detalhe?: string } | undefined {
  const linha = parseAgyErrorLinha(input.stderr);
  if (input.timedOut) return { kind: 'timeout', message: 'tempo limite excedido' };
  if (input.json?.finished_reason === 'print_timeout' || linha?.status === 'DEADLINE_EXCEEDED') {
    return { kind: 'timeout', message: 'o agy atingiu --print-timeout antes de terminar' };
  }
  const sucesso = input.exitCode === 0 && input.json?.status === 'SUCCESS';
  if (sucesso) return undefined;

  const texto = [input.json?.response ?? '', input.json?.error ?? '', linha?.short_error ?? '', input.stderr].join('\n');
  const detalhe = texto.trim().slice(0, 500);
  if (casaAlgum(padroes.quota, texto)) return { kind: 'quota', message: 'cota do Antigravity esgotada', detalhe };
  if (casaAlgum(padroes['rate-limit'], texto)) return { kind: 'rate-limit', message: 'limite de requisições do Antigravity', detalhe };
  if (casaAlgum(padroes.overloaded, texto)) return { kind: 'overloaded', message: 'modelo sobrecarregado', detalhe };
  if (linha?.status === 'UNAUTHENTICATED' || casaAlgum(padroes.auth, texto)) {
    return { kind: 'auth', message: 'não autenticado no Antigravity (rode `agy` e faça login)', detalhe };
  }
  if (input.json === undefined) return { kind: 'bad-output', message: 'saída não é o JSON esperado' };
  return { kind: 'unknown', message: (input.json.error || linha?.short_error || 'erro desconhecido').slice(0, 300) };
}

/**
 * `prefixo` são argumentos fixos antes dos da CLI (usado só nos testes, para rodar `node <fake>`
 * sem passar pelo shim .cmd). Em produção fica vazio: o bin vem da config.
 */
export function criarProviderAgy(bin: string, prefixo: string[] = [], padroes: PadroesErro = PADROES_AGY_PADRAO): Provider {
  return {
    id: 'antigravity',
    async run(req: RunRequest): Promise<RunResult> {
      const inicio = Date.now();
      let args: string[];
      try {
        let schemaPath: string | undefined;
        if (req.jsonSchema) {
          mkdirSync(req.rawDir, { recursive: true });
          schemaPath = join(req.rawDir, `${req.rawName}.schema.json`);
          writeFileSync(schemaPath, JSON.stringify(req.jsonSchema), 'utf8');
        }
        args = argsAgy(req, schemaPath);
      } catch (e) {
        return resultadoFalha('bad-input', (e as Error).message, inicio);
      }

      const p = await runProcess({
        bin,
        args: [...prefixo, ...args],
        cwd: req.cwd,
        timeoutMs: req.timeoutMs,
        env: { ...process.env, ...(req.env ?? {}) },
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

      const json = parseAgyJson(p.stdout);
      let erro = classificarErroAgy(
        {
          timedOut: p.timedOut,
          exitCode: p.exitCode,
          json,
          stderr: p.stderr,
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
          text: json?.response,
          structured: req.jsonSchema ? json?.structured_output : undefined,
          // O agy não informa o modelo efetivamente usado: modelsUsed fica vazio de propósito.
        },
      );
    },
  };
}
