import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { ProviderInputError } from './provider.js';
import { resolveBinary } from './bin.js';

export interface ProcessOptions {
  /** Caminho ou nome do binário (ex.: `claude`, `C:\\...\\agy.exe`). */
  bin: string;
  args: string[];
  cwd: string;
  /** Conteúdo enviado pelo stdin (e fechado em seguida). */
  stdin?: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  rawDir: string;
  rawName: string;
  signal?: AbortSignal;
  /** Limite, em bytes, do texto mantido em memória para parsing (o arquivo bruto é completo). */
  maxBytes?: number;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  rawPaths: { stdout: string; stderr: string };
  /** Preenchido quando o processo não pôde ser iniciado (ex.: binário não encontrado). */
  spawnError?: { kind: 'cli-missing' | 'bad-input'; message: string };
}

/** Caracteres que o cmd.exe interpreta. Em shims `.cmd` nenhum argumento pode conter um deles. */
const CMD_PERIGOSOS = /["%!^&|<>\r\n]/;

export interface CommandLine {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

/**
 * Monta a linha de execução. No Windows, executáveis `.exe` rodam direto.
 * Shims `.cmd`/`.bat` precisam de cmd.exe; nesse caso os argumentos são citados e
 * qualquer caractere que o cmd interpretaria faz a chamada falhar antes de executar (U11).
 */
export async function buildCommand(bin: string, args: string[]): Promise<CommandLine> {
  const resolvido = await resolveBinary(bin);
  if (!resolvido) {
    throw new ProviderInputError(`binário não encontrado: ${bin}`, 'cli-missing');
  }
  if (process.platform === 'win32' && resolvido.isCmdShim) {
    const suspeitos = [resolvido.path, ...args].filter((a) => CMD_PERIGOSOS.test(a));
    if (suspeitos.length > 0) {
      throw new ProviderInputError(
        `shim .cmd não aceita argumentos com caracteres especiais do cmd.exe (" % ! ^ & | < >). ` +
          `Instale o executável .exe da CLI ou passe o prompt por arquivo.`,
      );
    }
    const linha = [`"${resolvido.path}"`, ...args.map((a) => `"${a}"`)].join(' ');
    return {
      file: 'cmd.exe',
      args: ['/d', '/s', '/c', `"${linha}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: resolvido.path, args, windowsVerbatimArguments: false };
}

/** Mata a árvore de processos. Windows: taskkill /T /F. POSIX: grupo de processos (detached). */
export function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    });
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // grupo já encerrado
  }
  return Promise.resolve();
}

function abrirArquivo(caminho: string): WriteStream {
  return createWriteStream(caminho, { flags: 'w', encoding: 'utf8' });
}

/**
 * Executa um processo sem shell, com timeout duro (árvore morta), cancelamento por
 * AbortSignal e arquivamento bruto de stdout/stderr. Nunca lança por erro do processo:
 * o resultado descreve o que aconteceu, e a classificação fica com o provider.
 */
export async function runProcess(opts: ProcessOptions): Promise<ProcessResult> {
  mkdirSync(opts.rawDir, { recursive: true });
  const rawPaths = {
    stdout: join(opts.rawDir, `${opts.rawName}.stdout`),
    stderr: join(opts.rawDir, `${opts.rawName}.stderr`),
  };
  const maxBytes = opts.maxBytes ?? 32 * 1024 * 1024;

  let linha: CommandLine;
  try {
    linha = await buildCommand(opts.bin, opts.args);
  } catch (e) {
    const kind = e instanceof ProviderInputError && e.kind === 'cli-missing' ? 'cli-missing' : 'bad-input';
    return {
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: false,
      stdout: '',
      stderr: '',
      durationMs: 0,
      rawPaths,
      spawnError: { kind, message: (e as Error).message },
    };
  }

  const outArq = abrirArquivo(rawPaths.stdout);
  const errArq = abrirArquivo(rawPaths.stderr);
  const inicio = Date.now();

  return new Promise<ProcessResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let finalizado = false;

    const child: ChildProcess = spawn(linha.file, linha.args, {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      windowsVerbatimArguments: linha.windowsVerbatimArguments,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const encerrar = (exitCode: number | null, signal: string | null, spawnError?: ProcessResult['spawnError']) => {
      if (finalizado) return;
      finalizado = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      outArq.end();
      errArq.end();
      const resultado: ProcessResult = {
        exitCode,
        signal,
        timedOut,
        aborted,
        stdout,
        stderr,
        durationMs: Date.now() - inicio,
        rawPaths,
      };
      if (spawnError) resultado.spawnError = spawnError;
      resolve(resultado);
    };

    const matar = (): void => {
      void killTree(child.pid);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      matar();
    }, opts.timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      matar();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (d: Buffer) => {
      outArq.write(d);
      if (stdout.length < maxBytes) stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      errArq.write(d);
      if (stderr.length < maxBytes) stderr += d.toString('utf8');
    });
    child.stdin?.on('error', () => {
      // processo pode fechar o stdin antes do fim da escrita (ex.: erro de autenticação)
    });
    child.stdin?.end(opts.stdin ?? '');

    child.on('error', (err) => {
      encerrar(null, null, { kind: 'cli-missing', message: err.message });
    });
    child.on('close', (code, signal) => {
      encerrar(code, signal);
    });
  });
}
