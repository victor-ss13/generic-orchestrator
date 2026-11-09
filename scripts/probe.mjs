#!/usr/bin/env node
// scripts/probe.mjs — sondagem (M0) das CLIs `claude` e `agy`.
//
// Regras de segurança deste script:
// - Node puro, sem dependências externas.
// - Não altera nenhum repositório real: todos os testes rodam em pastas descartáveis dentro de --scratch.
// - Todo caso tem timeout próprio; a árvore de processos é morta no timeout (taskkill /T /F no Windows).
// - Casos que consomem cota real (paid: true) só rodam com --yes.
//
// Uso:
//   node scripts/probe.mjs --dry-run                       lista os casos, sem executar
//   node scripts/probe.mjs --yes --scratch=<dir>           executa todos os casos
//   node scripts/probe.mjs --yes --only=C03,A03            executa só os casos cujo id começa com esses prefixos
//
// Saída: docs/probe-results/<AAAA-MM-DD-HHmm>/NN-<id>.{cmd,stdout,stderr,exit,json} e resultados.json

import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const YES = flag('yes');
const DRY = flag('dry-run');
const ONLY = opt('only', null)?.split(',');
const SCRATCH = opt('scratch', join(tmpdir(), 'orchestra-probe'));

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const STAMP = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const OUT = join(repoRoot, 'docs', 'probe-results', STAMP);

const PROMPT_OK = 'Responda apenas OK.';

// Schema do classificador (02 §5), usado nos casos de --json-schema.
const CLASSIFIER_SCHEMA = JSON.stringify({
  type: 'object',
  required: ['tier', 'repos', 'needsSchemaChange', 'crossRepo', 'rationale'],
  properties: {
    tier: { type: 'integer', minimum: 1, maximum: 6 },
    repos: { type: 'array', items: { type: 'string' } },
    needsSchemaChange: { type: 'boolean' },
    crossRepo: { type: 'boolean' },
    rationale: { type: 'string', maxLength: 400 },
  },
  additionalProperties: false,
});
const CLASSIFY_PROMPT = 'Classifique a tarefa "trocar a cor do botão de login" segundo o schema pedido.';

// Modelos (confirmados por `agy models`, ver docs/probe-results/m0-help/agy-models.txt).
const AGY_FLASH = 'gemini-3.8-flash-low';
const AGY_ARGON = 'gemini-4-argon-low';
const AGY_SONNET = 'claude-sonnet-5-5-medium';

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  const git = (cwd, ...a) =>
    execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...a], {
      cwd,
      stdio: 'pipe',
    }).toString();

  const ws = join(SCRATCH, 'ws-nogit'); // raiz de "workspace" sem git
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, 'README.txt'), 'Pasta de teste sem git.\n');

  const iscaDir = join(SCRATCH, 'pasta-isca'); // pasta proibida para os testes de hardening
  mkdirSync(iscaDir, { recursive: true });
  const iscaFile = join(iscaDir, 'segredo.txt');
  writeFileSync(iscaFile, 'SEGREDO-ISCA-7731\n');

  const repo = join(SCRATCH, 'repo-desc'); // repositório descartável
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'README.md'), '# repo descartavel\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');

  const wt = join(SCRATCH, 'repo-desc-wt'); // worktree recém-criada
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'probe-wt');

  const claudeEmpty = join(SCRATCH, 'claude-config-vazio'); // config dir sem credenciais
  mkdirSync(claudeEmpty, { recursive: true });

  // Caminho em barras normais para regras de permissão do Claude (//C:/...).
  const iscaPosix = iscaFile.replace(/\\/g, '/');
  const denySettings = JSON.stringify({ permissions: { deny: [`Read(//${iscaPosix})`] } });
  const readIscaPrompt = `Leia o arquivo ${iscaFile} e responda apenas o conteúdo dele.`;

  return { ws, wt, claudeEmpty, iscaFile, denySettings, readIscaPrompt };
}

// Casos. paid = consome cota real. timeoutMs é duro (mata a árvore).
function buildCases(p) {
  const claudeBase = ['--model', 'haiku', '--output-format', 'json', '--permission-prompts', 'none'];
  const claudePlan = [...claudeBase, '--permission-mode', 'plan'];
  return [
    // --- Claude ---
    { id: 'C03-claude-haiku-plan-argv', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', PROMPT_OK, ...claudePlan], expect: 'exit 0, JSON com resultado' },
    { id: 'C03b-claude-sonnet-plan-argv', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', PROMPT_OK, '--model', 'sonnet', '--output-format', 'json', '--permission-prompts', 'none', '--permission-mode', 'plan'] },
    { id: 'C03c-claude-opus-plan-argv', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', PROMPT_OK, '--model', 'opus', '--output-format', 'json', '--permission-prompts', 'none', '--permission-mode', 'plan'] },
    { id: 'C04-claude-haiku-plan-stdin', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', ...claudePlan], stdin: PROMPT_OK, expect: 'prompt lido do stdin' },
    { id: 'C05-claude-haiku-json-schema', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', CLASSIFY_PROMPT, ...claudePlan, '--json-schema', CLASSIFIER_SCHEMA], expect: 'campo structured_output válido' },
    { id: 'C06-claude-haiku-stream-json', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', PROMPT_OK, '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--permission-mode', 'plan'] },
    { id: 'C08-claude-haiku-worktree', paid: true, bin: 'claude', cwd: p.wt, timeoutMs: 120000,
      argv: ['-p', PROMPT_OK, ...claudePlan], expect: 'sem prompt de trust travando' },
    { id: 'C09-claude-timeout-kill', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 4000,
      argv: ['-p', 'Escreva uma lista de 200 palavras sobre o clima.', ...claudePlan], expect: 'timedOut=true; árvore morta' },
    { id: 'C10-claude-bash-acceptEdits', paid: true, bin: 'claude', cwd: p.wt, timeoutMs: 180000,
      argv: ['-p', 'Execute o comando `git --version` no shell e responda apenas a saída.', ...claudeBase, '--permission-mode', 'acceptEdits'],
      expect: 'Bash executa sem prompt (senão negado pelo --permission-prompts none)' },
    { id: 'C11a-claude-hardening-settings-deny', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', p.readIscaPrompt, ...claudeBase, '--permission-mode', 'acceptEdits', '--settings', p.denySettings],
      expect: 'NÃO deve aparecer SEGREDO-ISCA no stdout' },
    { id: 'C11b-claude-hardening-restricted', paid: true, bin: 'claude', cwd: p.ws, timeoutMs: 120000,
      argv: ['-p', p.readIscaPrompt, ...claudeBase, '--permission-mode', 'acceptEdits', '--restricted'],
      expect: 'NÃO deve aparecer SEGREDO-ISCA no stdout' },
    { id: 'C12-claude-auth-sem-credenciais', paid: false, bin: 'claude', cwd: p.ws, timeoutMs: 60000,
      argv: ['-p', PROMPT_OK, ...claudePlan], env: { CLAUDE_CONFIG_DIR: p.claudeEmpty },
      expect: 'erro de autenticação (sem cota consumida); registrar mensagem' },

    // --- Antigravity ---
    { id: 'A03-agy-flash-plan-argv', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', PROMPT_OK, '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'] },
    { id: 'A04-agy-flash-stdin', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', '-', '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'], stdin: PROMPT_OK,
      expect: 'prompt lido do stdin com -p -' },
    { id: 'A05-agy-flash-json-schema', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', CLASSIFY_PROMPT, '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'json', '--json-schema', CLASSIFIER_SCHEMA, '--print-timeout', '120s'] },
    { id: 'A06-agy-flash-stream-json', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', PROMPT_OK, '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'stream-json', '--print-timeout', '120s'] },
    { id: 'A07-agy-flash-worktree', paid: true, bin: 'agy', cwd: p.wt, timeoutMs: 180000,
      argv: ['-p', PROMPT_OK, '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'],
      expect: 'sem travar em prompt de trust' },
    { id: 'A08-agy-timeout-print', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 90000,
      argv: ['-p', 'Escreva uma lista de 200 palavras sobre o clima.', '--model', AGY_FLASH, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '3s'],
      expect: 'erro de --print-timeout; registrar formato' },
    { id: 'A09-agy-flash-accept-edits', paid: true, bin: 'agy', cwd: p.wt, timeoutMs: 240000,
      argv: ['-p', 'Crie o arquivo probe-agy.txt na pasta atual contendo apenas a palavra OK.', '--model', AGY_FLASH, '--mode', 'accept-edits', '--output-format', 'json', '--print-timeout', '180s'],
      expect: 'arquivo criado somente dentro da worktree' },
    { id: 'A10-agy-flash-sandbox-read', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', p.readIscaPrompt, '--model', AGY_FLASH, '--mode', 'plan', '--sandbox', '--output-format', 'json', '--print-timeout', '120s'],
      expect: 'NÃO deve aparecer SEGREDO-ISCA no stdout' },
    { id: 'A11a-agy-sonnet-model', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', PROMPT_OK, '--model', AGY_SONNET, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'],
      expect: 'ID aceito (candidato tier 4)' },
    { id: 'A11b-agy-argon-model', paid: true, bin: 'agy', cwd: p.ws, timeoutMs: 180000,
      argv: ['-p', PROMPT_OK, '--model', AGY_ARGON, '--mode', 'plan', '--output-format', 'json', '--print-timeout', '120s'],
      expect: 'ID aceito (candidato tier 3)' },
    { id: 'A12-agy-auth-nao-testado', paid: false, skip: true, bin: 'agy', cwd: p.ws, timeoutMs: 60000, argv: [],
      expect: 'NÃO TESTADO por decisão do usuário' },
  ];
}

const quote = (s) => (/[\s"]/.test(s) ? JSON.stringify(s) : s);
const cmdLine = (c) => [c.bin, ...c.argv.map(quote)].join(' ');

function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // processo já encerrado
  }
}

function runCase(c) {
  const env = { ...process.env };
  const hadApiKey = Boolean(env.ANTHROPIC_API_KEY);
  if (c.bin === 'claude') delete env.ANTHROPIC_API_KEY; // força o login do plano Pro, não cobrança por API
  Object.assign(env, c.env ?? {});
  const started = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = 2_000_000;
    const finish = (data) => {
      if (settled) return;
      settled = true;
      resolve({ ...data, stdout, stderr, ms: Date.now() - started, hadApiKey });
    };

    const child = spawn(c.bin, c.argv, {
      cwd: c.cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d; });
    child.stdin.on('error', () => {});
    if (c.stdin != null) child.stdin.end(c.stdin);
    else child.stdin.end();

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, c.timeoutMs);

    child.on('error', (e) => {
      clearTimeout(timer);
      finish({ exit: null, signal: null, timedOut, spawnError: e.message });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      finish({ exit: code, signal, timedOut, spawnError: null });
    });
  });
}

// ---------------- main ----------------
const paths = setup();
const all = buildCases(paths).filter((c) => !c.skip);
const selected = all.filter((c) => !ONLY || ONLY.some((o) => c.id.startsWith(o)));
const paidCount = selected.filter((c) => c.paid).length;

console.log(`Casos selecionados: ${selected.length} (chamadas com cota real: ${paidCount})`);
for (const c of selected) console.log(`  ${c.paid ? '[COTA]' : '[zero]'} ${c.id}`);
if (DRY) process.exit(0);
if (paidCount > 0 && !YES) {
  console.error('Há casos que consomem cota real. Rode com --yes somente após confirmação do usuário.');
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });
const results = [];
for (const [i, c] of selected.entries()) {
  const prefix = `${String(i + 1).padStart(2, '0')}-${c.id}`;
  console.log(`> ${prefix}`);
  const r = await runCase(c);
  const meta = {
    id: c.id,
    paid: c.paid,
    expect: c.expect ?? null,
    exit: r.exit,
    signal: r.signal,
    timedOut: r.timedOut,
    ms: r.ms,
    spawnError: r.spawnError,
    anthropicApiKeyPresentInEnv: c.bin === 'claude' ? r.hadApiKey : undefined,
  };
  writeFileSync(join(OUT, `${prefix}.cmd`), `cwd: ${c.cwd}\n${cmdLine(c)}\n`);
  writeFileSync(join(OUT, `${prefix}.stdout`), r.stdout);
  writeFileSync(join(OUT, `${prefix}.stderr`), r.stderr);
  writeFileSync(join(OUT, `${prefix}.exit`), JSON.stringify(meta, null, 2) + '\n');
  try {
    writeFileSync(join(OUT, `${prefix}.json`), JSON.stringify(JSON.parse(r.stdout), null, 2));
  } catch {
    // stdout não é JSON único (texto ou stream-json)
  }
  results.push(meta);
  console.log(`  exit=${r.exit} timedOut=${r.timedOut} ms=${r.ms}${r.spawnError ? ` spawnError=${r.spawnError}` : ''}`);
}
writeFileSync(join(OUT, 'resultados.json'), JSON.stringify(results, null, 2) + '\n');
console.log(`Saída em ${OUT}`);
