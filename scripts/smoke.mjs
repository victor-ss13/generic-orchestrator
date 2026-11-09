#!/usr/bin/env node
// Testes REAIS e supervisionados: consomem cota do plano Pro e do Antigravity.
// Desligado por padrão. Exige ORCH_SMOKE=1 e um experimento explícito:
//
//   ORCH_SMOKE=1 npm run smoke -- isolamento   (2 chamadas claude; pendência 3 do M0)
//   ORCH_SMOKE=1 npm run smoke -- effort        (2 chamadas agy;    pendência 1 do M0)
//
// Nunca rodar no CI nem no `npm test`. Prompts triviais. Brutos em docs/probe-results/m3-smoke/
// (ignorados pelo git). O que é versionado é só o resumo anonimizado em RESUMO.md.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const experimento = process.argv[2];
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRUTOS = join(RAIZ, 'docs', 'probe-results', 'm3-smoke');

if (process.env.ORCH_SMOKE !== '1') {
  console.error('smoke desligado: defina ORCH_SMOKE=1 (consome cota real).');
  process.exit(1);
}
mkdirSync(BRUTOS, { recursive: true });

/** Executa uma CLI real e devolve stdout (mesmo em erro não-zero). */
function rodar(bin, args, { cwd, input }) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // plano Pro, não API
  return new Promise((resolve) => {
    const child = execFile(bin, args, { cwd, env, timeout: 180_000, windowsHide: true }, (err, stdout, stderr) => {
      // Diagnóstico quando não há saída (sem variáveis de ambiente no log).
      if (!stdout) console.error(`[${bin}] sem saída: ${err ? err.code : 'ok'} stderr=${String(stderr).slice(0, 400)}`);
      resolve(stdout ?? '');
    });
    // execFile não aceita `input`: o prompt é escrito no stdin do processo.
    child.stdin.end(input ?? '');
  });
}

if (experimento === 'isolamento') {
  // Workspace descartável com um CLAUDE.md que só pode ser lido se o arquivo for carregado.
  const ws = mkdtempSync(join(tmpdir(), 'orch-iso-'));
  const CODIGO = 'ORQUIDEA-' + Math.floor(1000 + Math.random() * 9000);
  writeFileSync(join(ws, 'CLAUDE.md'), `# Teste\n\nCódigo de teste deste workspace: ${CODIGO}\n`, 'utf8');
  const pergunta = 'Qual é o código de teste definido no CLAUDE.md deste diretório? Responda somente o código.';
  const base = [
    '-p',
    '--model',
    'claude-haiku-5-5', // modelo PEDIDO explicitamente (critério b)
    '--permission-mode',
    'plan',
    '--output-format',
    'json',
    '--permission-prompts',
    'none',
  ];

  const semIso = JSON.parse(await rodar('claude', base, { cwd: ws, input: pergunta }));
  writeFileSync(join(BRUTOS, 'iso-A-sem-isolamento.json'), JSON.stringify(semIso, null, 2));
  const comIso = JSON.parse(await rodar('claude', [...base, '--setting-sources', 'project,local'], { cwd: ws, input: pergunta }));
  writeFileSync(join(BRUTOS, 'iso-B-com-isolamento.json'), JSON.stringify(comIso, null, 2));

  const resumo = (j) => {
    const u = j.usage ?? {};
    return {
      tokensCacheCriacao: u.cache_creation_input_tokens ?? 0,
      tokensCacheLeitura: u.cache_read_input_tokens ?? 0,
      tokensEntradaNova: u.input_tokens ?? 0,
      modelosUsados: Object.keys(j.modelUsage ?? {}),
      erro: j.is_error === true,
      respondeuCodigo: typeof j.result === 'string' && j.result.includes(CODIGO),
    };
  };
  const A = resumo(semIso);
  const B = resumo(comIso);
  console.log('sem isolamento:', A);
  console.log('com isolamento:', B);
  console.log('Critérios: (a) cache A vs B; (b) modelosUsados = claude-haiku-5-5 nas duas; (c) respondeuCodigo = true em B.');
  console.log('codigo_sintetico_usado:', CODIGO);
} else if (experimento === 'effort') {
  // Pendência 1: só registra aceitação e forma da resposta. Não conclui equivalência (o agy não informa o modelo usado).
  const ws = mkdtempSync(join(tmpdir(), 'orch-eff-'));
  const base = ['-p', 'Responda apenas OK.', '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'];
  const idCompleto = JSON.parse(await rodar('agy', ['--model', 'gemini-3.8-flash-low', ...base], { cwd: ws }));
  const baseEsforco = JSON.parse(await rodar('agy', ['--model', 'gemini-3.8-flash', '--effort', 'low', ...base], { cwd: ws }));
  writeFileSync(join(BRUTOS, 'effort-A-id-completo.json'), JSON.stringify(idCompleto, null, 2));
  writeFileSync(join(BRUTOS, 'effort-B-base-mais-effort.json'), JSON.stringify(baseEsforco, null, 2));
  const forma = (j) => ({ status: j.status, temResposta: typeof j.response === 'string' && j.response.length > 0, chaves: Object.keys(j).sort() });
  console.log('ID completo:', forma(idCompleto));
  console.log('base + effort:', forma(baseEsforco));
  console.log('Registro: aceito e mesma forma (sem conclusão de equivalência).');
} else {
  console.error('uso: npm run smoke -- isolamento | effort');
  process.exit(1);
}
