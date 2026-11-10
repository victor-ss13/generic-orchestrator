import type { ErrorKind, NegacaoPermissao, RunError, RunResult, RunUsage } from './provider.js';

export interface SumarioProcesso {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  rawPaths: { stdout: string; stderr: string };
}

const SEM_BRUTO = { stdout: '', stderr: '' };

/** Resultado de uma execução que nem chegou a rodar (entrada inválida, binário ausente). */
export function resultadoFalha(
  kind: ErrorKind,
  message: string,
  inicio: number,
  rawPaths: { stdout: string; stderr: string } = SEM_BRUTO,
): RunResult {
  return {
    ok: false,
    text: '',
    exitCode: null,
    signal: null,
    timedOut: false,
    durationMs: Date.now() - inicio,
    error: { kind, message },
    rawPaths,
  };
}

/** Resultado de uma execução que rodou: sucesso ou erro classificado. */
export function resultadoProcesso(
  p: SumarioProcesso,
  erro: RunError | undefined,
  dados: {
    text?: string | undefined;
    structured?: unknown;
    modelsUsed?: string[] | undefined;
    usage?: RunUsage | undefined;
    permissionDenials?: NegacaoPermissao[] | undefined;
  },
): RunResult {
  const result: RunResult = {
    ok: erro === undefined,
    text: erro ? '' : (dados.text ?? ''),
    exitCode: p.exitCode,
    signal: p.signal,
    timedOut: p.timedOut,
    durationMs: p.durationMs,
    rawPaths: p.rawPaths,
  };
  if (dados.structured !== undefined) result.structured = dados.structured;
  if (dados.modelsUsed) result.modelsUsed = dados.modelsUsed;
  if (dados.usage) result.usage = dados.usage;
  if (dados.permissionDenials && dados.permissionDenials.length > 0) result.permissionDenials = dados.permissionDenials;
  if (erro) result.error = erro;
  return result;
}
