#!/usr/bin/env node
// Mede a taxa de falha intermitente dos testes: roda os arquivos indicados em loop, sob carga artificial moderada
// (CPU + um pouco de disco, por processos filhos), e grava um JSONL com o resultado de cada execução.
//
// Uso:
//   node scripts/flaky-loop.mjs --runs 30 --workers 4 --max-minutes 15 --out resultado.jsonl [arquivos...]
//
// Padrão: arquivos = os de concorrência/arquivos temporários (m9, lanes, scope-guard, lock-stress, providers,
// state-locks), workers = metade dos núcleos, no máximo 15 minutos por rodada. A carga NUNCA passa de metade dos
// núcleos (a máquina é compartilhada) e termina junto com o script.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (nome, padrao) => {
  const i = args.indexOf(`--${nome}`);
  return i >= 0 ? args[i + 1] : padrao;
};
const nucleos = cpus().length;
const runs = Number(opt('runs', '30'));
const workers = Math.min(Number(opt('workers', String(Math.max(1, Math.floor(nucleos / 2))))), Math.max(1, Math.floor(nucleos / 2)));
const maxMin = Number(opt('max-minutes', '15'));
const out = opt('out', 'flaky-loop.jsonl');
const arquivosPosicionais = args.filter((a, i) => !a.startsWith('--') && !['--runs', '--workers', '--max-minutes', '--out'].includes(args[i - 1] ?? ''));
const ARQUIVOS_PADRAO = [
  'test/integration/m9.test.ts',
  'test/integration/lanes.test.ts',
  'test/integration/scope-guard.test.ts',
  'test/integration/lock-stress.test.ts',
  'test/integration/providers.test.ts',
  'test/unit/state-locks.test.ts',
];
const arquivos = arquivosPosicionais.length > 0 ? arquivosPosicionais : ARQUIVOS_PADRAO;

// ---- carga (perfil v2): cada filho alterna CPU (~40 ms) com churn de DISCO — escrita, leitura e remoção de arquivos
// de 512 KB e leitura de arquivos grandes do node_modules —, que é o que um `ng build` faz e o que deixa antivírus e
// indexador do Windows lentos (a CPU sozinha não reproduzia as falhas). No máximo metade dos núcleos.
const CARGA = `
const fs = require('fs'), path = require('path'), os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-load-'));
const grandes = [];
try {
  const base = path.join(process.argv[1], 'node_modules', 'typescript', 'lib');
  for (const f of fs.readdirSync(base)) { const p = path.join(base, f); if (fs.statSync(p).size > 500000) grandes.push(p); }
} catch {}
const bloco = Buffer.alloc(512 * 1024, 7);
let n = 0;
const fim = Date.now() + ${maxMin * 60_000 + 60_000};
while (Date.now() < fim) {
  const t = Date.now() + 40;
  while (Date.now() < t) Math.sqrt(Math.random());
  try {
    const arqs = [];
    for (let i = 0; i < 6; i++) { const f = path.join(dir, 'f' + ((n++) % 60)); fs.writeFileSync(f, bloco); arqs.push(f); }
    for (const f of arqs) fs.readFileSync(f);
    for (const f of arqs) fs.unlinkSync(f);
    for (let i = 0; i < 2 && grandes.length; i++) fs.readFileSync(grandes[(n + i) % grandes.length]);
  } catch {}
}
fs.rmSync(dir, { recursive: true, force: true });
`;
const filhos = [];
for (let i = 0; i < workers; i++) filhos.push(spawn(process.execPath, ['-e', CARGA, process.cwd()], { stdio: 'ignore' }));
const encerrarCarga = () => {
  for (const f of filhos) {
    try {
      f.kill();
    } catch {
      /* já encerrou */
    }
  }
};
process.on('exit', encerrarCarga);
process.on('SIGINT', () => process.exit(130));

const vitest = join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs');
const inicio = Date.now();
let feitas = 0;
let comFalha = 0;
const falhasPorTeste = new Map();
writeFileSync(out, '');
const pasta = join(tmpdir(), `flaky-loop-${process.pid}`);
mkdirSync(pasta, { recursive: true });

function rodarUma(n) {
  return new Promise((resolve) => {
    const json = join(pasta, `r${n}.json`);
    const t0 = Date.now();
    const extra = ['--config', 'vitest.all.config.ts']; // todos os arquivos, rápidos e lentos (os indicados na linha de comando)
    const p = spawn(process.execPath, [vitest, 'run', ...extra, ...arquivos, '--reporter=json', `--outputFile.json=${json}`], { stdio: ['ignore', 'ignore', 'pipe'] });
    let erroTexto = '';
    p.stderr.on('data', (d) => (erroTexto += d));
    p.on('close', (code) => {
      const falhas = [];
      let total = 0;
      const porArquivo = {};
      if (existsSync(json)) {
        try {
          const r = JSON.parse(readFileSync(json, 'utf8'));
          total = r.numTotalTests ?? 0;
          for (const f of r.testResults ?? []) porArquivo[f.name.split(/[\\/]/).pop()] = Math.round((f.endTime ?? 0) - (f.startTime ?? 0));
          for (const f of r.testResults ?? []) {
            if (f.status === 'failed' && (f.assertionResults ?? []).every((a) => a.status !== 'failed')) falhas.push({ teste: `${f.name.split(/[\\/]/).pop()} (arquivo)`, msg: String(f.message ?? '').slice(0, 700) });
            for (const a of f.assertionResults ?? []) if (a.status === 'failed') falhas.push({ teste: `${f.name.split(/[\\/]/).pop()} > ${a.fullName}`, msg: (a.failureMessages ?? []).join(' ').slice(0, 700) });
          }
        } catch (e) {
          falhas.push({ teste: '(json ilegível)', msg: String(e).slice(0, 200) });
        }
        rmSync(json, { force: true });
      } else {
        falhas.push({ teste: '(sem relatório)', msg: erroTexto.slice(0, 700) });
      }
      // erros não atribuídos a teste (ex.: ENOENT em operação assíncrona solta) saem pelo código de saída
      const naoAtribuido = code !== 0 && falhas.length === 0;
      if (naoAtribuido) falhas.push({ teste: '(erro fora de teste)', msg: erroTexto.slice(-400) });
      resolve({ run: n, ms: Date.now() - t0, code, total, porArquivo, falhas });
    });
  });
}

for (let n = 1; n <= runs; n++) {
  if (Date.now() - inicio > maxMin * 60_000) {
    console.log(`limite de ${maxMin} min atingido após ${feitas} execução(ões); retome em outra rodada`);
    break;
  }
  const r = await rodarUma(n);
  feitas++;
  if (r.falhas.length > 0) comFalha++;
  for (const f of r.falhas) falhasPorTeste.set(f.teste, (falhasPorTeste.get(f.teste) ?? 0) + 1);
  appendFileSync(out, JSON.stringify(r) + '\n');
  console.log(`#${n} ${(r.ms / 1000).toFixed(0)}s exit=${r.code} testes=${r.total} falhas=${r.falhas.length}`);
}
encerrarCarga();
rmSync(pasta, { recursive: true, force: true });
console.log(`\nRESUMO: ${feitas} execução(ões), ${comFalha} com falha (${feitas ? ((comFalha / feitas) * 100).toFixed(1) : 0}%), carga=${workers} de ${nucleos} núcleos, ${((Date.now() - inicio) / 60000).toFixed(1)} min`);
for (const [t, c] of [...falhasPorTeste].sort((a, b) => b[1] - a[1])) console.log(`  ${c}x ${t}`);
