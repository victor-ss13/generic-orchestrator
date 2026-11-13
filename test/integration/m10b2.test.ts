import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ResolvedConfig } from '../../src/config/load.js';
import type { DepsPipeline } from '../../src/core/pipeline.js';
import { executarRun, mensagemFinal, retomarTarefa, type OpcoesRun } from '../../src/core/run.js';
import { adicionarNaFila } from '../../src/core/scheduler.js';
import { lerEventos, lerTarefa, pastaTarefa } from '../../src/core/state.js';
import { criarAmbiente, devReport, editaProducao, PLANO_SEM_MIGRATION, reviewReport, testReport, type Ambiente, type PassoRoteiro } from '../helpers/pipeline-env.js';
import { usarTimeouts } from '../helpers/timeouts.js';

/**
 * M10b2 (bloco A) com CLIs falsas: caixa original dos caminhos previstos (A-4b), política de EOL no pipeline (A-6),
 * `--plan-diff` por run (A-7) e marcação de dry-run (A-2). Nenhuma chamada real; repositórios descartáveis em tmp.
 */
usarTimeouts('lento');

let amb: Ambiente;
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, stdio: 'ignore' });

beforeAll(async () => {
  amb = await criarAmbiente();
  git(amb.shared('app'), 'config', 'core.autocrlf', 'false'); // config comum às worktrees: EOL determinístico
  const wt = amb.wt('app', 'claude');
  await writeFile(join(wt, 'eol.txt'), 'um\r\ndois\r\ntres\r\nquatro\r\n');
  git(wt, 'add', 'eol.txt');
  git(wt, 'commit', '-q', '-m', 'arquivo CRLF');
});
afterAll(async () => {
  await amb.destruir();
});
beforeEach(async () => {
  await amb.reset();
});

const deps = (): DepsPipeline => ({ providers: amb.providers, esperar: async () => undefined, backoffMs: () => 0, intervaloEsperaMs: 1 });
const cfgCom = (pipeline: Partial<ResolvedConfig['pipeline']>): ResolvedConfig => ({ ...amb.cfg, pipeline: { ...amb.cfg.pipeline, ...pipeline } });
const rodar = (opts: Partial<OpcoesRun> = {}, cfg: ResolvedConfig = amb.cfg) => executarRun(cfg, { descricao: 'x', tier: 2, ...opts }, deps());
const eventos = (id: string) => lerEventos(amb.cfg.stateDir, id);
const wt = () => amb.wt('app', 'claude');
const plano = (secao3: string): PassoRoteiro => ({ text: PLANO_SEM_MIGRATION.replace('- src/a.ts — muda a constante', secao3) });
const rev = (): PassoRoteiro => ({ text: reviewReport('{{iter}}', 'APPROVED') });
const tst = (): PassoRoteiro => ({ text: testReport('{{iter}}', 'PASSED') });
const dev = (extras: Array<{ path: string; content: string }> = []): PassoRoteiro => ({ text: devReport('{{iter}}'), writes: [...editaProducao(wt(), 'dev-{{iter}}'), ...extras] });
const arq = (rel: string, content: string) => ({ path: join(wt(), ...rel.split('/')), content });

describe('A-4b (pendência 43): o plano guarda a caixa original dos caminhos previstos', () => {
  it('arquivosPrevistos fica normalizado; arquivosPrevistosOriginais guarda como o plano escreveu; o aviso usa o original', async () => {
    await amb.roteiro({ planner: [plano('- `Src/Domain/Widget.cs`: muda\n- src/a.ts')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    const salvo = (await lerTarefa(amb.cfg.stateDir, t.id))!;
    expect(salvo.arquivosPrevistos).toEqual(['src/domain/widget.cs', 'src/a.ts']);
    expect(salvo.arquivosPrevistosOriginais).toEqual(['Src/Domain/Widget.cs', 'src/a.ts']);
    const ev = (await eventos(t.id)).find((e) => e.event === 'plan_diff_mismatch');
    expect(ev).toMatchObject({ faltando: ['Src/Domain/Widget.cs'] }); // nome com a caixa original, não em minúsculas
  });
});

describe('A-6 (pendência 24): política de EOL no pipeline', () => {
  const planoEol = () => plano('- src/a.ts\n- eol.txt');

  it('o handoff do Developer manda preservar o EOL', async () => {
    await amb.roteiro({ planner: [planoEol()], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    const h = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'iter-01', 'handoff-developer.md'), 'utf8');
    expect(h).toMatch(/Fim de linha \(EOL\): preserve/);
  });

  it('linha LF inserida num arquivo CRLF ⇒ evento eol_mismatch (aviso), a tarefa segue e o resumo traz o aviso', async () => {
    await amb.roteiro({ planner: [planoEol()], developer: [dev([arq('eol.txt', 'um\r\nINSERIDA-LF\ndois\r\ntres\r\nquatro\r\n')])], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done'); // não bloqueia
    const ev = (await eventos(t.id)).find((e) => e.event === 'eol_mismatch');
    expect(ev).toMatchObject({ iter: 1, arquivo: 'eol.txt', esperado: 'CRLF', divergentes: 1 });
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toMatch(/EOL \(iteração 1\): eol\.txt usa CRLF/);
  });

  it('inserção com o EOL certo não gera evento; eolCheck=false desliga o aviso', async () => {
    await amb.roteiro({ planner: [planoEol()], developer: [dev([arq('eol.txt', 'um\r\nINSERIDA-CRLF\r\ndois\r\ntres\r\nquatro\r\n')])], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect((await eventos(t.id)).some((e) => e.event === 'eol_mismatch')).toBe(false);

    await amb.reset();
    await amb.roteiro({ planner: [planoEol()], developer: [dev([arq('eol.txt', 'um\r\nINSERIDA-LF\ndois\r\ntres\r\nquatro\r\n')])], reviewer: [rev()], tester: [tst()] });
    const t2 = await rodar({}, cfgCom({ eolCheck: false }));
    expect(t2.status).toBe('done');
    expect((await eventos(t2.id)).some((e) => e.event === 'eol_mismatch')).toBe(false);
  });
});

describe('A-7: --plan-diff por run sobrepõe pipeline.planDiffCheck', () => {
  const planoUm = () => plano('- src/a.ts — muda a constante');
  const devExtra = () => dev([arq('src/extra.ts', 'export const e = 1;\n')]);

  it('config warn + flag block: para com plan_diff_mismatch; grava a flag na tarefa; resume preserva e segue', async () => {
    await amb.roteiro({ planner: [planoUm()], developer: [devExtra()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar({ planDiff: 'block' });
    expect(t.status).toBe('needs_user');
    expect(t.motivo).toBe('plan_diff_mismatch');
    expect(t.planDiffCheck).toBe('block');
    expect((await eventos(t.id)).find((e) => e.event === 'plan_diff_mismatch')).toMatchObject({ modo: 'block' });
    const r = await retomarTarefa(amb.cfg, t.id, deps());
    expect(r.status).toBe('done');
    expect(r.planDiffCheck).toBe('block');
    const resumo = await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8');
    expect(resumo).toMatch(/Plano × diff: block \(flag do run\)/);
  });

  it('config block + flag off: não compara (nenhum evento) mesmo com arquivo extra', async () => {
    await amb.roteiro({ planner: [planoUm()], developer: [devExtra()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar({ planDiff: 'off' }, cfgCom({ planDiffCheck: 'block' }));
    expect(t.status).toBe('done');
    expect((await eventos(t.id)).some((e) => e.event === 'plan_diff_mismatch')).toBe(false);
  });

  it('sem a flag vale a config (warn: não para)', async () => {
    await amb.roteiro({ planner: [planoUm()], developer: [devExtra()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(t.status).toBe('done');
    expect(t.planDiffCheck).toBeUndefined();
    expect((await eventos(t.id)).find((e) => e.event === 'plan_diff_mismatch')).toMatchObject({ modo: 'warn' });
  });

  it('queue add grava o modo na tarefa', async () => {
    const t = await adicionarNaFila(amb.cfg, { descricao: 'x', tier: 2, planDiff: 'block' });
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.planDiffCheck).toBe('block');
    const t2 = await adicionarNaFila(amb.cfg, { descricao: 'y', tier: 2 });
    expect((await lerTarefa(amb.cfg.stateDir, t2.id))?.planDiffCheck).toBeUndefined();
  });
});

describe('A-2 e A-1: o dry-run é gravado marcado e não anuncia resumo', () => {
  it('task.json do dry-run tem dryRun:true; a mensagem final não cita summary.md; o arquivo realmente não existe', async () => {
    const t = await rodar({ dryRun: true });
    expect(t.status).toBe('done');
    expect((await lerTarefa(amb.cfg.stateDir, t.id))?.dryRun).toBe(true);
    expect(mensagemFinal(t, amb.cfg).join('\n')).not.toMatch(/Resumo:/);
    await expect(readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).rejects.toThrow();
  });
  it('controle: a execução real tem summary.md e a mensagem cita o caminho', async () => {
    await amb.roteiro({ planner: [plano('- src/a.ts')], developer: [dev()], reviewer: [rev()], tester: [tst()] });
    const t = await rodar();
    expect(mensagemFinal(t, amb.cfg).join('\n')).toMatch(/Resumo: .*summary\.md/);
    expect((await readFile(join(pastaTarefa(amb.cfg.stateDir, t.id), 'summary.md'), 'utf8')).length).toBeGreaterThan(0);
  });
});
