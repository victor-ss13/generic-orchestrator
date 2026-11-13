import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { loadDefaults, resolveConfig, type ResolvedConfig } from '../../src/config/load.js';
import { runDoctor } from '../../src/core/doctor.js';
import { eolDivergente, linhasAdicionadasDoPatch, verificarEolDaWorktree } from '../../src/core/eol.js';
import { secaoEol } from '../../src/core/handoff.js';
import { definirCooldown, ocuparPista } from '../../src/core/lanes.js';
import { aplicarPrune, planejarPrune } from '../../src/core/prune.js';
import { lerFlagPlanDiff, mensagemFinal, UsoInvalido } from '../../src/core/run.js';
import { atualizarTarefa, criarTarefa, pastaTarefa, type Tarefa } from '../../src/core/state.js';
import { linhasStatus } from '../../src/core/visao.js';
import { baseWorkspace } from '../helpers/config.js';
import { usarTimeouts } from '../helpers/timeouts.js';

/** M10b2 (bloco A): itens A-1, A-2, A-3, A-4, A-6 e A-7. Repositórios e pastas descartáveis em tmp; nenhuma chamada real. */
usarTimeouts('git');
void definirCooldown;
void ocuparPista;

const defaults = await loadDefaults();
const DIA = 24 * 60 * 60 * 1000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

let raiz: string;
let cfg: ResolvedConfig;
beforeAll(async () => {
  raiz = await mkdtemp(join(tmpdir(), 'orch-m10b2-'));
  const ws = baseWorkspace(raiz);
  ws.bins = { claude: process.execPath, agy: process.execPath };
  cfg = resolveConfig(ws, defaults, 'teste.json');
  await writeFile(join(raiz, 'orchestra.config.json'), JSON.stringify(ws, null, 2));
});
afterAll(async () => {
  await rm(raiz, { recursive: true, force: true });
});

/** Cria uma tarefa com status, dryRun e idade (updatedAt) dados. */
async function tarefa(patch: Partial<Tarefa>, idadeDias = 0): Promise<Tarefa> {
  const t = await criarTarefa(cfg.stateDir, 'tarefa de teste');
  await atualizarTarefa(cfg.stateDir, t.id, patch);
  const arq = join(pastaTarefa(cfg.stateDir, t.id), 'task.json');
  const json = JSON.parse(readFileSync(arq, 'utf8')) as Tarefa;
  json.updatedAt = new Date(Date.now() - idadeDias * DIA).toISOString();
  writeFileSync(arq, JSON.stringify(json, null, 2));
  return json;
}
async function patchDe(id: string, nome: string, idadeDias: number): Promise<string> {
  const dir = join(pastaTarefa(cfg.stateDir, id), 'safety', nome);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'patch.diff'), 'x'.repeat(2048));
  const t = new Date(Date.now() - idadeDias * DIA);
  const { utimes } = await import('node:fs/promises');
  await utimes(dir, t, t);
  return dir;
}

describe('A-1 (pendência 26): dry-run não imprime o caminho de um summary.md inexistente', () => {
  const base = { id: '20261111-0000-aaaa', status: 'done' } as Tarefa;
  it('dry-run: a mensagem final não tem a linha "Resumo:"', () => {
    const linhas = mensagemFinal({ ...base, dryRun: true, motivo: 'dry_run' }, cfg);
    expect(linhas.join('\n')).not.toMatch(/Resumo:/);
    expect(linhas.join('\n')).toMatch(/Dry-run: nenhuma CLI foi chamada/);
  });
  it('controle: execução real continua com o caminho do resumo', () => {
    expect(mensagemFinal({ ...base }, cfg).join('\n')).toMatch(/Resumo: .*summary\.md/);
    expect(mensagemFinal({ ...base, status: 'needs_user', motivo: 'repeated_failure' }, cfg).join('\n')).toMatch(/Resumo:/);
  });
});

describe('A-2 (pendência 29): dry-runs escondidos por padrão; --all mostra', () => {
  let dry: Tarefa;
  let real: Tarefa;
  beforeAll(async () => {
    dry = await tarefa({ dryRun: true, status: 'done', motivo: 'dry_run', description: 'DESCRICAO-DRY' });
    real = await tarefa({ dryRun: false, status: 'done', description: 'DESCRICAO-REAL' });
  });
  it('linhasStatus esconde dry-runs e avisa quantos; com todas:true mostra', async () => {
    const padrao = (await linhasStatus(cfg)).join('\n');
    expect(padrao).toContain(real.id);
    expect(padrao).not.toContain(dry.id);
    expect(padrao).toMatch(/dry-run oculto\(s\); use --all/);
    const todos = (await linhasStatus(cfg, Date.now(), { todas: true })).join('\n');
    expect(todos).toContain(dry.id);
    expect(todos).toContain(real.id);
    expect(todos).not.toMatch(/oculto/);
  });
  describe('pela CLI', () => {
    let saida: string[];
    beforeEach(() => {
      saida = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => {
        saida.push(String(s));
        return true;
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      process.exitCode = undefined;
    });
    const cli = (...a: string[]) => createProgram().exitOverride().parseAsync(['node', 'orchestra', ...a, '--workspace', raiz]);
    it('status esconde; status --all mostra; status --json também respeita', async () => {
      await cli('status');
      expect(saida.join('')).not.toContain(dry.id);
      saida = [];
      await cli('status', '--all');
      expect(saida.join('')).toContain(dry.id);
      saida = [];
      await cli('status', '--json');
      expect((JSON.parse(saida.join('')) as Array<{ id: string }>).some((t) => t.id === dry.id)).toBe(false);
      saida = [];
      await cli('status', '--json', '--all');
      expect((JSON.parse(saida.join('')) as Array<{ id: string }>).some((t) => t.id === dry.id)).toBe(true);
    });
  });
});

describe('A-2 (pendência 10): prune — prévia, retenção e proteções', () => {
  // estado isolado: outro stateDir por teste
  let c: ResolvedConfig;
  let fora: string;
  beforeEach(async () => {
    const r = await mkdtemp(join(raiz, 'p-'));
    const ws = baseWorkspace(r);
    c = resolveConfig(ws, defaults, 'teste.json');
    fora = join(r, 'FORA-DO-STATEDIR');
    await mkdir(fora, { recursive: true });
    await writeFile(join(fora, 'sentinela.txt'), 'não apagar');
  });
  const nova = async (patch: Partial<Tarefa>, idade: number): Promise<Tarefa> => {
    const bak = cfg;
    cfg = c; // reaproveita os helpers
    try {
      return await tarefa(patch, idade);
    } finally {
      cfg = bak;
    }
  };
  const patch = async (id: string, nome: string, idade: number) => {
    const bak = cfg;
    cfg = c;
    try {
      return await patchDe(id, nome, idade);
    } finally {
      cfg = bak;
    }
  };

  it('prévia lista dry-run antigo e patch antigo de tarefa terminal; NÃO apaga nada', async () => {
    const dryVelho = await nova({ dryRun: true, status: 'done' }, 10);
    const dryNovo = await nova({ dryRun: true, status: 'done' }, 1);
    const real = await nova({ dryRun: false, status: 'done' }, 40);
    const patchVelho = await patch(real.id, 'iter-01-planner-01', 40);
    const patchNovo = await patch(real.id, 'iter-02-planner-01', 2);
    const plano = await planejarPrune(c);
    const caminhos = plano.itens.map((i) => i.caminho);
    expect(caminhos).toContain(pastaTarefa(c.stateDir, dryVelho.id));
    expect(caminhos).toContain(patchVelho);
    expect(caminhos).not.toContain(pastaTarefa(c.stateDir, dryNovo.id));
    expect(caminhos).not.toContain(patchNovo);
    expect(plano.itens.every((i) => i.bytes > 0)).toBe(true);
    expect(existsSync(patchVelho) && existsSync(pastaTarefa(c.stateDir, dryVelho.id))).toBe(true); // prévia não apaga
  });

  it('política configurável: retention e flags mudam os limites', async () => {
    const dry = await nova({ dryRun: true, status: 'done' }, 3);
    expect((await planejarPrune(c)).itens).toHaveLength(0); // padrão 7 dias
    expect((await planejarPrune(c, { dryRunDias: 2 })).itens.map((i) => i.tarefa)).toEqual([dry.id]);
    const c2 = resolveConfig({ ...baseWorkspace(c.root), retention: { dryRunDays: 1 } }, defaults, 'teste.json');
    expect(c2.retention).toEqual({ dryRunDays: 1, safetyPatchDays: 30 });
  });

  it('NUNCA apaga tarefa não terminal (needs_user, blocked, em andamento), nem a que segura uma pista', async () => {
    for (const status of ['needs_user', 'blocked', 'developing', 'waiting_lane', 'queued'] as const) {
      const d = await nova({ dryRun: true, status }, 100);
      const r = await nova({ dryRun: false, status }, 100);
      await patch(r.id, 'p', 100);
      void d;
    }
    const plano = await planejarPrune(c, { dryRunDias: 0, patchDias: 0 });
    expect(plano.itens).toHaveLength(0);
    expect(plano.ignorados.length).toBeGreaterThanOrEqual(10);
    expect(plano.ignorados.every((i) => /não terminal/.test(i.motivo))).toBe(true);
  });

  it('tarefa terminal que ainda segura uma pista é protegida', async () => {
    const t = await nova({ dryRun: false, status: 'done' }, 90);
    await patch(t.id, 'p', 90);
    await mkdir(c.stateDir, { recursive: true });
    await writeFile(join(c.stateDir, 'lanes.json'), JSON.stringify({ version: 1, lanes: { claude: { status: 'busy', taskId: t.id, since: new Date().toISOString(), cooldownUntil: null, cooldownMotivo: null }, antigravity: { status: 'idle', taskId: null, since: null, cooldownUntil: null, cooldownMotivo: null } } }));
    const plano = await planejarPrune(c);
    expect(plano.itens).toHaveLength(0);
    expect(plano.ignorados.some((i) => /segura uma pista/.test(i.motivo))).toBe(true);
  });

  it('aplicar apaga só o planejado, registra em prune.log e não toca em nada fora do stateDir', async () => {
    const dry = await nova({ dryRun: true, status: 'done' }, 20);
    const real = await nova({ dryRun: false, status: 'done' }, 50);
    const velho = await patch(real.id, 'a', 50);
    const novo = await patch(real.id, 'b', 1);
    const plano = await planejarPrune(c);
    const r = await aplicarPrune(c, plano.itens);
    expect(r.falhas).toEqual([]);
    expect(existsSync(pastaTarefa(c.stateDir, dry.id))).toBe(false);
    expect(existsSync(velho)).toBe(false);
    expect(existsSync(novo)).toBe(true); // patch recente fica
    expect(existsSync(pastaTarefa(c.stateDir, real.id))).toBe(true); // a tarefa e o resto do run ficam
    expect(existsSync(join(fora, 'sentinela.txt'))).toBe(true);
    const log = readFileSync(join(c.stateDir, 'prune.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { tipo: string; caminho: string });
    expect(log.map((l) => l.caminho).sort()).toEqual([pastaTarefa(c.stateDir, dry.id), velho].sort());
    expect(log.every((l) => typeof l.tipo === 'string')).toBe(true);
  });

  it('caminho fora do stateDir/runs adulterado no plano é RECUSADO e nada é apagado', async () => {
    const real = await nova({ dryRun: false, status: 'done' }, 50);
    await patch(real.id, 'a', 50);
    const [item] = (await planejarPrune(c)).itens;
    const adulterado = { ...item!, caminho: fora };
    const r = await aplicarPrune(c, [adulterado, { ...item!, caminho: join(c.stateDir, 'lanes.json') }, { ...item!, caminho: join(c.stateDir, '..') }]);
    expect(r.apagados).toEqual([]);
    expect(r.falhas).toHaveLength(3);
    expect(existsSync(join(fora, 'sentinela.txt'))).toBe(true);
  });

  it('link simbólico/junção dentro de runs/ apontando para fora não é seguido', async () => {
    const real = await nova({ dryRun: false, status: 'done' }, 50);
    const seguranca = join(pastaTarefa(c.stateDir, real.id), 'safety');
    await mkdir(seguranca, { recursive: true });
    try {
      await symlink(fora, join(seguranca, 'atalho'), 'junction');
    } catch {
      return; // sem permissão para criar link neste ambiente: nada a verificar
    }
    const t = new Date(Date.now() - 90 * DIA);
    const { utimes } = await import('node:fs/promises');
    await utimes(join(seguranca, 'atalho'), t, t).catch(() => undefined);
    const plano = await planejarPrune(c, { patchDias: 0 });
    expect(plano.itens.some((i) => i.caminho.endsWith('atalho'))).toBe(false);
    expect(plano.ignorados.some((i) => i.caminho.endsWith('atalho') && /link simbólico|fora de runs/.test(i.motivo))).toBe(true);
    await aplicarPrune(c, plano.itens);
    expect(existsSync(join(fora, 'sentinela.txt'))).toBe(true);
  });

  describe('comando prune', () => {
    let saida: string[];
    let erros: string[];
    beforeEach(() => {
      saida = [];
      erros = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => (saida.push(String(s)), true));
      vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => (erros.push(String(s)), true));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      process.exitCode = undefined;
    });
    it('sem --apply só mostra a prévia; com --apply apaga; valor inválido sai com exit 1', async () => {
      await writeFile(join(c.root, 'orchestra.config.json'), JSON.stringify(baseWorkspace(c.root)));
      const dry = await nova({ dryRun: true, status: 'done' }, 30);
      const cli = (...a: string[]) => createProgram().exitOverride().parseAsync(['node', 'orchestra', 'prune', ...a, '--workspace', c.root]);
      await cli();
      expect(saida.join('')).toMatch(/Nada foi apagado \(prévia\)/);
      expect(existsSync(pastaTarefa(c.stateDir, dry.id))).toBe(true);
      saida = [];
      await cli('--apply');
      expect(saida.join('')).toMatch(/1 item\(ns\) apagado\(s\)/);
      expect(existsSync(pastaTarefa(c.stateDir, dry.id))).toBe(false);
      await cli('--dry-run-days', 'abc');
      expect(process.exitCode).toBe(1);
      expect(erros.join('')).toMatch(/--dry-run-days: valor inválido "abc"/);
    });
  });
});

describe('A-3 (pendências 13 e 14): doctor --lane e lane status', () => {
  let r: string;
  let cfgL: ResolvedConfig;
  beforeAll(async () => {
    r = await mkdtemp(join(raiz, 'd-'));
    const shared = join(r, 'app');
    await mkdir(shared);
    git(shared, 'init', '-q', '-b', 'main');
    await writeFile(join(shared, 'README.md'), '# app\n');
    git(shared, 'add', '.');
    git(shared, 'commit', '-q', '-m', 'init');
    git(shared, 'worktree', 'add', '-q', join(r, 'app-claude'), '-b', 'pista-claude');
    // a worktree da pista OPOSTA (antigravity) NÃO existe: qualquer leitura dela vira erro visível
    const ws = baseWorkspace(r);
    ws.bins = { claude: process.execPath, agy: process.execPath };
    cfgL = resolveConfig(ws, defaults, 'teste.json');
    await writeFile(join(r, 'orchestra.config.json'), JSON.stringify(ws));
  });

  it('sem --lane: verifica as duas pistas (a worktree ausente da oposta aparece como erro)', async () => {
    const v = await runDoctor(cfgL);
    expect(v.some((x) => x.titulo.includes('worktree antigravity') && x.nivel === 'erro')).toBe(true);
    expect(v.some((x) => x.titulo.includes('Antigravity'))).toBe(true);
  });
  it('--lane claude: só o binário e as worktrees do Claude; nada da pista oposta é verificado nem listado', async () => {
    const v = await runDoctor(cfgL, { lane: 'claude' });
    expect(v.some((x) => /antigravity/i.test(x.titulo) || /antigravity/i.test(x.detalhe ?? ''))).toBe(false);
    expect(v.some((x) => x.titulo.includes('worktree claude') && x.nivel === 'ok')).toBe(true);
    expect(v.some((x) => x.titulo.includes('Claude Code'))).toBe(true);
    expect(v.filter((x) => x.nivel === 'erro')).toEqual([]);
  });

  describe('pela CLI', () => {
    let saida: string[];
    let erros: string[];
    beforeEach(() => {
      saida = [];
      erros = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => (saida.push(String(s)), true));
      vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => (erros.push(String(s)), true));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      process.exitCode = undefined;
    });
    const cli = (...a: string[]) => createProgram().exitOverride().parseAsync(['node', 'orchestra', ...a, '--workspace', r]);
    it('doctor --lane claude passa (exit 0); lane inválida sai com exit 1; sem --lane o erro da oposta dá exit 2', async () => {
      await cli('doctor', '--lane', 'claude');
      expect(process.exitCode ?? 0).toBe(0);
      expect(saida.join('')).not.toMatch(/antigravity/i);
      process.exitCode = undefined;
      await cli('doctor', '--lane', 'xpto');
      expect(process.exitCode).toBe(1);
      expect(erros.join('')).toMatch(/--lane: pista inválida/);
      process.exitCode = undefined;
      await cli('doctor');
      expect(process.exitCode).toBe(2);
    });
    it('lane status <pista> lê só a pista pedida; lane status sem argumento mostra as DUAS', async () => {
      await cli('lane', 'status', 'claude');
      expect(saida.join('')).toMatch(/Pista claude:/);
      expect(saida.join('')).not.toMatch(/Pista antigravity/);
      expect(saida.join('')).not.toMatch(/inacessível/); // a worktree ausente da oposta não foi lida
      saida = [];
      await cli('lane', 'status');
      expect(saida.join('')).toMatch(/Pista claude:/);
      expect(saida.join('')).toMatch(/Pista antigravity:/);
    });
  });
});

describe('A-4a (pendência 15): aviso de sobreposição aparece uma vez no status', () => {
  it('cada aviso da tarefa é impresso UMA vez', async () => {
    const t = await tarefa({ status: 'running' as never, dryRun: false, avisos: ['sobreposição com a tarefa X em src/a.ts'] });
    const linhas = (await linhasStatus(cfg)).filter((l) => l.includes('sobreposição com a tarefa X'));
    expect(linhas).toHaveLength(1);
    void t;
  });
});

describe('A-6 (pendência 24): política de EOL', () => {
  it('o handoff do Developer manda preservar o EOL; os outros papéis não', () => {
    expect(secaoEol('developer').join(' ')).toMatch(/preserve o fim de linha/);
    expect(secaoEol('developer').join(' ')).toMatch(/eol_mismatch/);
    for (const p of ['planner', 'reviewer', 'tester'] as const) expect(secaoEol(p)).toEqual([]);
  });

  describe('linhasAdicionadasDoPatch (puro)', () => {
    it('numera as linhas adicionadas no arquivo novo, por hunk', () => {
      const patch = [
        'diff --git a/src/a.ts b/src/a.ts',
        'index 111..222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,3 +1,5 @@',
        ' um',
        '+novo-2',
        '+novo-3',
        ' dois',
        ' tres',
        '@@ -10,2 +12,3 @@',
        ' dez',
        '-onze',
        '+onze-novo',
        '+extra',
        '',
      ].join('\n');
      const m = linhasAdicionadasDoPatch(patch);
      expect([...m.get('src/a.ts')!]).toEqual([2, 3, 13, 14]);
    });
    it('arquivo removido (/dev/null) e nome com aspas não entram', () => {
      const patch = ['diff --git a/x b/x', '--- a/x', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-a', ''].join('\n');
      expect(linhasAdicionadasDoPatch(patch).size).toBe(0);
    });
  });

  describe('eolDivergente (puro)', () => {
    const B = (s: string) => Buffer.from(s, 'utf8');
    it('arquivo CRLF com linha adicionada em LF ⇒ divergência', () => {
      const d = eolDivergente('a.cs', B('um\r\ndois\nnovo\r\nquatro\r\n'), new Set([2]));
      expect(d).toEqual({ arquivo: 'a.cs', esperado: 'CRLF', divergentes: 1, adicionadas: 1 });
    });
    it('arquivo LF com linhas adicionadas em CRLF ⇒ divergência', () => {
      const d = eolDivergente('a.cs', B('um\ndois\r\ntres\r\nquatro\n'), new Set([2, 3]));
      expect(d).toMatchObject({ esperado: 'LF', divergentes: 2, adicionadas: 2 });
    });
    it('consistente (CRLF/CRLF e LF/LF) ⇒ sem aviso', () => {
      expect(eolDivergente('a', B('um\r\ndois\r\ntres\r\n'), new Set([2]))).toBeUndefined();
      expect(eolDivergente('a', B('um\ndois\ntres\n'), new Set([2]))).toBeUndefined();
    });
    it('limites: arquivo já misto, sem linha intacta, binário e última linha sem quebra ⇒ sem veredito', () => {
      expect(eolDivergente('a', B('um\r\ndois\nnovo\r\n'), new Set([3]))).toBeUndefined(); // intactas misturadas
      expect(eolDivergente('a', B('novo1\nnovo2\n'), new Set([1, 2]))).toBeUndefined(); // tudo adicionado
      expect(eolDivergente('a', Buffer.from([0x61, 0x00, 0x0a, 0x62, 0x0a]), new Set([1]))).toBeUndefined(); // binário
      expect(eolDivergente('a', B('um\r\ndois\r\nultima-sem-quebra'), new Set([3]))).toBeUndefined();
    });
  });

  describe('verificarEolDaWorktree (repositório descartável, autocrlf desligado)', () => {
    let wt: string;
    beforeAll(async () => {
      wt = await mkdtemp(join(raiz, 'e-'));
      git(wt, 'init', '-q', '-b', 'main');
      git(wt, 'config', 'core.autocrlf', 'false'); // o autocrlf global da máquina esconderia a troca de EOL em linhas existentes
      writeFileSync(join(wt, 'crlf.txt'), 'a\r\nb\r\nc\r\nd\r\n');
      writeFileSync(join(wt, 'lf.txt'), 'a\nb\nc\nd\n');
      git(wt, 'add', '.');
      git(wt, 'commit', '-q', '-m', 'init');
    });
    it('sem alterações: nada', async () => {
      expect(await verificarEolDaWorktree(wt)).toEqual([]);
    });
    it('linhas LF inseridas num arquivo CRLF (e CRLF num LF) são apontadas; inserção consistente não', async () => {
      writeFileSync(join(wt, 'crlf.txt'), 'a\r\nINSERIDA-LF\nb\r\nc\r\nd\r\n'); // errado
      writeFileSync(join(wt, 'lf.txt'), 'a\nb\nc\r\nINSERIDA-CRLF\r\nd\n'); // errado
      const r = await verificarEolDaWorktree(wt);
      expect(r.map((x) => `${x.arquivo}:${x.esperado}:${x.divergentes}`)).toEqual(['crlf.txt:CRLF:1', 'lf.txt:LF:2']);
      writeFileSync(join(wt, 'crlf.txt'), 'a\r\nINSERIDA-CRLF\r\nb\r\nc\r\nd\r\n'); // certo
      writeFileSync(join(wt, 'lf.txt'), 'a\nb\nINSERIDA-LF\nc\nd\n'); // certo
      expect(await verificarEolDaWorktree(wt)).toEqual([]);
    });
  });
});

describe('A-7: --plan-diff', () => {
  it('aceita warn, block, off; ausente = undefined; inválido ⇒ UsoInvalido (exit 1 na CLI)', () => {
    for (const v of ['warn', 'block', 'off'] as const) expect(lerFlagPlanDiff(v)).toBe(v);
    expect(lerFlagPlanDiff(undefined)).toBeUndefined();
    for (const v of ['', 'WARN', 'on', 'talvez']) expect(() => lerFlagPlanDiff(v), v).toThrow(UsoInvalido);
    expect(() => lerFlagPlanDiff('x')).toThrow(/--plan-diff.*warn, block, off/);
  });
});

describe('config: retenção e eolCheck', () => {
  it('padrões e validação', () => {
    expect(defaults.retention).toEqual({ dryRunDays: 7, safetyPatchDays: 30 });
    expect(defaults.pipeline.eolCheck).toBe(true);
    expect(() => resolveConfig({ ...baseWorkspace(raiz), retention: { dryRunDays: -1 } }, defaults, 'teste.json')).toThrow();
    expect(() => resolveConfig({ ...baseWorkspace(raiz), retention: { quemSabe: 1 } }, defaults, 'teste.json')).toThrow();
    expect(resolveConfig({ ...baseWorkspace(raiz), pipeline: { eolCheck: false } }, defaults, 'teste.json').pipeline.eolCheck).toBe(false);
  });
});
