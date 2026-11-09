#!/usr/bin/env node
// Testes REAIS e supervisionados: consomem cota do plano Pro e do Antigravity.
// Desligado por padrão. Exige ORCH_SMOKE=1 e um experimento explícito:
//
//   ORCH_SMOKE=1 npm run smoke -- isolamento   (2 chamadas claude; pendência 3 do M0)
//   ORCH_SMOKE=1 npm run smoke -- effort        (2 chamadas agy;    pendência 1 do M0)
//
// Nunca rodar no CI nem no `npm test`. Prompts triviais.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileP = promisify(execFile);
const experimento = process.argv[2];

if (process.env.ORCH_SMOKE !== '1') {
  console.error('smoke desligado: defina ORCH_SMOKE=1 (consome cota real).');
  process.exit(1);
}

const cwd = mkdtempSync(join(tmpdir(), 'orch-smoke-'));
const env = { ...process.env };
delete env.ANTHROPIC_API_KEY; // plano Pro, não API
const PROMPT = 'Responda apenas OK.';

async function rodar(bin, args, input) {
  try {
    const { stdout } = await execFileP(bin, args, { cwd, env, timeout: 180_000, windowsHide: true, input });
    return stdout;
  } catch (e) {
    return e.stdout ?? String(e);
  }
}

if (experimento === 'isolamento') {
  // Compara a sessão com e sem isolamento: hooks de SessionStart (plugins) e modelo usado sem --model.
  const base = ['-p', '--permission-mode', 'plan', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
  const semIsolamento = await rodar('claude', base, PROMPT);
  const comIsolamento = await rodar('claude', [...base, '--setting-sources', 'project,local'], PROMPT);
  const resumo = (txt) => {
    const linhas = txt.split('\n').filter(Boolean).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return {};
      }
    });
    const hooks = linhas.filter((o) => o.subtype === 'hook_started').length;
    const res = linhas.find((o) => o.type === 'result');
    return { hooksSessionStart: hooks, modelos: res ? Object.keys(res.modelUsage ?? {}) : [], resultado: res?.result };
  };
  console.log('sem isolamento:', resumo(semIsolamento));
  console.log('com isolamento:', resumo(comIsolamento));
  console.log('Critério: com isolamento, sem hooks de plugin e sem o modelo global; autenticação preservada (resultado OK).');
} else if (experimento === 'effort') {
  // Pendência 1: `--model base --effort low` equivale ao ID `base-low`? A saída do agy não informa o modelo usado,
  // então o teste só prova aceitação e forma da resposta. Equivalência exata fica como limitação.
  const base = ['-p', PROMPT, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'];
  const idCompleto = JSON.parse(await rodar('agy', ['--model', 'gemini-3.8-flash-low', ...base]));
  const flags = JSON.parse(await rodar('agy', ['--model', 'gemini-3.8-flash', '--effort', 'low', ...base]));
  console.log('ID completo  :', { status: idCompleto.status, resposta: idCompleto.response, usage: idCompleto.usage });
  console.log('base+effort :', { status: flags.status, resposta: flags.response, usage: flags.usage });
  console.log('Critério: ambos SUCCESS e resposta equivalente. A igualdade de modelo não é verificável pela saída do agy.');
} else {
  console.error('uso: npm run smoke -- isolamento | effort');
  process.exit(1);
}
