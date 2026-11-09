#!/usr/bin/env node
// CLI falsa do Antigravity (agy), para testes. Nunca usa cota real.
// Roteiro: ORCH_FAKE_SCENARIO. Formatos de sucesso e de timeout copiados do M0 (A03, A08, A09).
// O cenário `quota` é PROVISÓRIO (pendência 5): a mensagem real de cota ainda não foi observada.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const cenario = process.env.ORCH_FAKE_SCENARIO ?? 'ok';
const valorDe = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--version')) {
  process.stdout.write('1.5.3-fake\n');
  process.exit(0);
}

const prompt = valorDe('-p') ?? '';

function emitir(obj, codigo = 0, stderr = '') {
  process.stdout.write(JSON.stringify(obj) + '\n');
  if (stderr) process.stderr.write(stderr + '\n');
  process.exit(codigo);
}

const base = { conversation_id: 'fake-conv', duration_seconds: 0.1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } };

switch (cenario) {
  case 'ok':
    emitir({ ...base, status: 'SUCCESS', response: 'OK\n' });
    break;
  case 'eco-args':
    emitir({ ...base, status: 'SUCCESS', response: JSON.stringify(args) });
    break;
  case 'schema':
    emitir({
      ...base,
      status: 'SUCCESS',
      response: '',
      structured_output: { tier: 1, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'fake' },
    });
    break;
  case 'timeout':
    // Formato real do M0 (A08): exit 3, status ERROR, finished_reason print_timeout, AGY_ERROR no stderr.
    emitir(
      {
        ...base,
        status: 'ERROR',
        response: '',
        error: 'print timeout after 3s with the turn still in progress; the response is partial',
        finished_reason: 'print_timeout',
      },
      3,
      'AGY_ERROR: {"short_error":"print timeout after 3s","status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout"}',
    );
    break;
  case 'quota':
    // PROVISÓRIO (pendência 5): formato inventado até a mensagem real aparecer.
    emitir(
      { ...base, status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded for this plan' },
      1,
      'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED: quota exceeded","status":"RESOURCE_EXHAUSTED","retryable":false}',
    );
    break;
  case 'auth':
    emitir({ ...base, status: 'ERROR', response: '', error: 'unauthenticated' }, 1, 'AGY_ERROR: {"short_error":"unauthenticated","status":"UNAUTHENTICATED","retryable":false}');
    break;
  case 'malformado':
    process.stdout.write('texto puro, sem json\n');
    process.exit(0);
    break;
  case 'hang': {
    const neto = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    if (process.env.ORCH_FAKE_PIDFILE) writeFileSync(process.env.ORCH_FAKE_PIDFILE, String(neto.pid));
    setInterval(() => {}, 1000);
    break;
  }
  default:
    process.stderr.write(`cenário desconhecido: ${cenario} (prompt: ${prompt.length} chars)\n`);
    process.exit(9);
}
