// Roteiro das CLIs falsas (M7a). Usado por fake-claude.mjs e fake-agy.mjs quando ORCH_FAKE_SCRIPT aponta
// para um arquivo JSON. Nunca usa cota real.
//
// Formato do arquivo de roteiro:
//   { "<papel>": [ passo, passo, ... ], "default": passo }
// com papel em: classifier, planner, developer, reviewer, tester. O N-ésimo chamado de um papel usa o
// N-ésimo passo; esgotada a lista, repete o último. O papel e a iteração vêm do cabeçalho do handoff
// ("# HANDOFF — DEVELOPER (ITER 2)"); sem cabeçalho, `--json-schema` indica o classificador.
//
// Passo:
//   text        resposta final (aceita {{iter}} e {{role}})
//   structured  saída estruturada (classificador)
//   writes      [{ path, content }] arquivos gravados antes de responder (simula edição do agente)
//   error       quota | rate-limit | auth | overloaded | malformado | exit
//   delayMs     espera antes de responder (para testar cancelamento)
//   denials     [{ tool_name, tool_input }] devolvidos em permission_denials (só fake-claude)
//
// Contabilidade: ORCH_FAKE_SCRIPT + ".state.json" (contadores por papel) e ".calls.jsonl" (uma linha por chamada,
// com papel, iteração, provider, modelo, modo e flags de hardening) para os testes conferirem o que foi chamado.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function valorDe(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

export function proximoPasso(provedor, args, prompt) {
  const arquivo = process.env.ORCH_FAKE_SCRIPT;
  const roteiro = JSON.parse(readFileSync(arquivo, 'utf8'));
  const m = /^# HANDOFF — (\w+) \(ITER (\d+)\)/m.exec(prompt);
  const papel = m ? m[1].toLowerCase() : args.includes('--json-schema') ? 'classifier' : 'desconhecido';
  const iter = m ? Number(m[2]) : 0;

  const estadoPath = `${arquivo}.state.json`;
  const estado = existsSync(estadoPath) ? JSON.parse(readFileSync(estadoPath, 'utf8')) : {};
  const n = estado[papel] ?? 0;
  estado[papel] = n + 1;
  writeFileSync(estadoPath, JSON.stringify(estado));

  const lista = roteiro[papel] ?? [];
  const passo = lista.length > 0 ? lista[Math.min(n, lista.length - 1)] : roteiro.default;

  const disallowedIdx = args.indexOf('--disallowedTools');
  appendFileSync(
    `${arquivo}.calls.jsonl`,
    JSON.stringify({
      provedor,
      papel,
      iter,
      chamada: n + 1,
      model: valorDe(args, '--model') ?? null,
      mode: valorDe(args, '--permission-mode') ?? valorDe(args, '--mode') ?? null,
      settings: valorDe(args, '--settings') ?? null,
      disallowed: disallowedIdx >= 0 ? args.slice(disallowedIdx + 1) : [],
      cwd: process.cwd(),
      pid: process.pid,
    }) + '\n',
  );
  return { papel, iter, passo: passo ?? {} };
}

/** Grava os arquivos do passo (simula o agente editando), com {{iter}}/{{role}} no conteúdo. Vale também para passos com erro. */
export function aplicarEscritas({ papel, iter, passo }) {
  for (const w of passo.writes ?? []) {
    mkdirSync(dirname(w.path), { recursive: true });
    writeFileSync(w.path, w.content.replaceAll("{{iter}}", String(iter)).replaceAll("{{role}}", papel), "utf8");
  }
}

/** Texto final do passo. */
export function aplicarPasso({ papel, iter, passo }) {
  aplicarEscritas({ papel, iter, passo });
  return String(passo.text ?? "OK").replaceAll("{{iter}}", String(iter)).replaceAll("{{role}}", papel);
}

export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
