#!/usr/bin/env node
// Calibração do classificador com o Flash REAL (M4). Consome cota. Opt-in: exige ORCH_SMOKE=1.
//
//   ORCH_SMOKE=1 node scripts/calibrate-classifier.mjs           (10 tarefas, teto de 20 chamadas)
//   ORCH_SMOKE=1 node scripts/calibrate-classifier.mjs --ponto-b  (1 chamada: isolamento + Sonnet)
//
// Usa dist/ (rodar `npm run build` antes). Não escreve nada no workspace real: a config é uma cópia
// do exemplo com root numa pasta de scratch. Brutos em docs/probe-results/m4-calibracao/ (ignorados).
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRUTOS = join(RAIZ, 'docs', 'probe-results', 'm4-calibracao');
const TETO_CHAMADAS = 20;

if (process.env.ORCH_SMOKE !== '1') {
  console.error('calibração desligada: defina ORCH_SMOKE=1 (consome cota real).');
  process.exit(1);
}
mkdirSync(BRUTOS, { recursive: true });

if (process.argv.includes('--ponto-b')) {
  // Ponto (b): pedir Sonnet explicitamente com isolamento; o modelo usado deve ser o Sonnet, não o haiku global.
  const ws = mkdtempSync(join(tmpdir(), 'orch-pb-'));
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  const args = ['-p', '--model', 'claude-sonnet-5-5', '--setting-sources', 'project,local', '--permission-mode', 'plan', '--output-format', 'json', '--permission-prompts', 'none'];
  const saida = await new Promise((res) => {
    const child = execFile('claude', args, { cwd: ws, env, timeout: 180_000, windowsHide: true }, (err, stdout) => res(stdout ?? ''));
    child.stdin.end('Responda apenas OK.');
  });
  writeFileSync(join(BRUTOS, 'ponto-b-sonnet.json'), saida, 'utf8');
  const j = JSON.parse(saida);
  console.log(JSON.stringify({
    modelosUsados: Object.keys(j.modelUsage ?? {}),
    usouSonnet: Object.keys(j.modelUsage ?? {}).some((m) => m.includes('sonnet')),
    usouHaiku: Object.keys(j.modelUsage ?? {}).some((m) => m.includes('haiku')),
    erro: j.is_error === true,
    resposta: j.result,
  }, null, 2));
  process.exit(0);
}

// ----- Calibração do classificador -----
const dist = (p) => import(pathToFileURL(join(RAIZ, 'dist', p)).href);
const { loadConfig } = await dist('config/load.js');
const { classificar } = await dist('core/classifier.js');
const { criarProviders } = await dist('providers/index.js');

const scratch = mkdtempSync(join(tmpdir(), 'orch-cal-'));
const exemplo = JSON.parse(readFileSync(join(RAIZ, 'examples', 'monorepo-dotnet-angular', 'orchestra.config.json'), 'utf8'));
exemplo.root = resolve(scratch).replace(/\\/g, '/'); // nunca o workspace real
writeFileSync(join(scratch, 'orchestra.config.json'), JSON.stringify(exemplo, null, 2));
const cfg = await loadConfig(scratch);

const amostras = JSON.parse(readFileSync(join(RAIZ, 'test', 'fixtures', 'classifier-samples.json'), 'utf8')).tarefas;
const providers = criarProviders(cfg);
const real = providers[cfg.classifier.provider];

let chamadas = 0;
const contado = {
  id: real.id,
  async run(req) {
    chamadas++;
    if (chamadas > TETO_CHAMADAS) throw new Error(`teto de ${TETO_CHAMADAS} chamadas atingido`);
    return real.run(req);
  },
};

const linhas = [];
for (const t of amostras) {
  const r = await classificar({ descricao: t.descricao, cfg, provider: contado });
  const tierOk = Math.abs(r.tier - t.tierEsperado) <= 1;
  linhas.push({
    id: t.id,
    tierEsperado: t.tierEsperado,
    tierObtido: r.tier,
    tierModelo: r.tierModelo ?? null,
    origem: r.origem,
    dentroDe1: tierOk,
    nscEsperado: t.needsSchemaChange === true,
    nscObtido: r.needsSchemaChange,
    crossEsperado: t.crossRepo === true,
    crossObtido: r.crossRepo,
    reposEsperados: t.repos,
    reposObtidos: r.repos,
    reposDescartados: r.reposDescartados,
    reprompts: r.reprompts,
    pisos: r.pisosAplicados,
    motivoFallback: r.motivoFallback ?? null,
  });
  console.log(`#${t.id} esperado=${t.tierEsperado} obtido=${r.tier} (modelo=${r.tierModelo ?? '-'}) origem=${r.origem} reprompts=${r.reprompts}`);
}

writeFileSync(join(BRUTOS, 'calibracao.json'), JSON.stringify(linhas, null, 2), 'utf8');

const validas = linhas.filter((l) => l.origem === 'modelo').length;
const dentro1 = linhas.filter((l) => l.dentroDe1).length;
const nscEsp = linhas.filter((l) => l.nscEsperado);
const nscOk = nscEsp.filter((l) => l.nscObtido).length;
const reprompts = linhas.reduce((s, l) => s + l.reprompts, 0);
console.log(JSON.stringify({
  chamadasReais: chamadas,
  respostasValidas: validas,
  dentroDeMais1: dentro1,
  needsSchemaCorretos: `${nscOk}/${nscEsp.length}`,
  reprompts,
  criterios: {
    validas9de10: validas >= 9,
    dentro8de10: dentro1 >= 8,
    nscTodos: nscOk === nscEsp.length,
    chamadasAte21: chamadas <= 21,
  },
}, null, 2));
