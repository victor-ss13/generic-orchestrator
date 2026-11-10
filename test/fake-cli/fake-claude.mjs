#!/usr/bin/env node
// CLI falsa do Claude Code, para testes. Nunca usa cota real.
// Roteiro: variável ORCH_FAKE_SCENARIO (padrão: ok). Formatos copiados das saídas reais do M0.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { aplicarEscritas, aplicarPasso, esperar, proximoPasso } from './roteiro.mjs';

const args = process.argv.slice(2);
const cenario = process.env.ORCH_FAKE_SCENARIO ?? 'ok';
const valorDe = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--version')) {
  process.stdout.write('2.1.0-fake (Claude Code)\n');
  process.exit(0);
}

async function lerStdin() {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (s += d));
    process.stdin.on('end', () => resolve(s));
  });
}

const stdin = await lerStdin();
const modelo = valorDe('--model') ?? 'desconhecido';

function emitir(obj, codigo = 0) {
  process.stdout.write(JSON.stringify(obj) + '\n');
  process.exit(codigo);
}

const base = { duration_api_ms: 1, stop_reason: 'end_turn', total_cost_usd: 0, permission_denials: [] };

// Roteiro (M7a): ORCH_FAKE_SCRIPT tem prioridade sobre ORCH_FAKE_SCENARIO. Ver roteiro.mjs.
if (process.env.ORCH_FAKE_SCRIPT) {
  const passo = proximoPasso('claude', args, stdin);
  if (passo.passo.delayMs) await esperar(passo.passo.delayMs);
  aplicarEscritas(passo); // o agente pode ter escrito antes de falhar
  const erro = passo.passo.error;
  base.permission_denials = passo.passo.denials ?? []; // simula negações de permissão ({ tool_name, tool_input })
  const txt = passo.passo.errorText;
  if (erro === 'custom') emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: txt ?? 'erro personalizado', terminal_reason: 'api_error' }, 1);
  if (erro === 'auth') emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', terminal_reason: 'api_error' }, 1);
  if (erro === 'rate-limit') emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: txt ?? "You've hit your limit · resets 3pm", terminal_reason: 'api_error' }, 1);
  if (erro === 'overloaded') emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: 'API Error: overloaded_error', terminal_reason: 'api_error' }, 1);
  if (erro === 'malformado') {
    process.stdout.write('isto não é json\n');
    process.exit(0);
  }
  if (erro === 'exit') {
    process.stderr.write('falha inesperada\n');
    process.exit(2);
  }
  const texto = aplicarPasso(passo);
  emitir({
    ...base,
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: texto,
    ...(passo.passo.structured !== undefined ? { structured_output: passo.passo.structured } : {}),
    total_cost_usd: passo.passo.costUsd ?? 0,
    modelUsage: { [modelo]: {} },
  });
}

switch (cenario) {
  case 'ok':
    emitir({ ...base, type: 'result', subtype: 'success', is_error: false, result: 'OK', modelUsage: { [modelo]: {} } });
    break;
  case 'eco-stdin':
    emitir({ ...base, type: 'result', subtype: 'success', is_error: false, result: stdin.trim(), modelUsage: { [modelo]: {} } });
    break;
  case 'eco-args':
    emitir({ ...base, type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(args), modelUsage: { [modelo]: {} } });
    break;
  case 'schema':
    emitir({
      ...base,
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '',
      structured_output: { tier: 1, repos: [], needsSchemaChange: false, crossRepo: false, rationale: 'fake' },
      modelUsage: { [modelo]: {} },
    });
    break;
  case 'auth':
    // Formato real do M0 (C12): exit 1, is_error true, texto "Not logged in".
    emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', terminal_reason: 'api_error' }, 1);
    break;
  case 'rate-limit':
    emitir({ ...base, type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit · resets 3pm", terminal_reason: 'api_error' }, 1);
    break;
  case 'malformado':
    process.stdout.write('isto não é json\n');
    process.exit(0);
    break;
  case 'erro-exit':
    process.stderr.write('falha inesperada\n');
    process.exit(2);
    break;
  case 'hang': {
    // Cria um processo-neto que herda o stdout e grava o pid, para o teste verificar a árvore morta.
    const neto = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    if (process.env.ORCH_FAKE_PIDFILE) writeFileSync(process.env.ORCH_FAKE_PIDFILE, String(neto.pid));
    setInterval(() => {}, 1000);
    break;
  }
  default:
    process.stderr.write(`cenário desconhecido: ${cenario}\n`);
    process.exit(9);
}
