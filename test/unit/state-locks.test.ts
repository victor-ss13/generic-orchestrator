import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adquirirLock, liberarLock, lockOrfao, processoVivo, type Lock } from '../../src/core/locks.js';
import {
  atualizarTarefa,
  criarTarefa,
  escreverAtomico,
  gerarIdTarefa,
  lerEventos,
  lerTarefa,
  listarTarefas,
  pastaTarefa,
  registrarEvento,
} from '../../src/core/state.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-m5-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** PID de um processo que já terminou (morto de verdade). */
async function pidMorto(): Promise<number> {
  const filho = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await new Promise((r) => filho.on('exit', r));
  return filho.pid!;
}

describe('escrita atômica', () => {
  it('grava e substitui o conteúdo sem deixar temporários', async () => {
    const caminho = join(dir, 'x', 'estado.json');
    await escreverAtomico(caminho, '{"a":1}');
    await escreverAtomico(caminho, '{"a":2}');
    const { readFile } = await import('node:fs/promises');
    expect(JSON.parse(await readFile(caminho, 'utf8'))).toEqual({ a: 2 });
    expect((await readdir(join(dir, 'x'))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('eventos (append-only)', () => {
  it('acrescenta em ordem e lê de volta', async () => {
    await registrarEvento(dir, 't1', { event: 'a' });
    await registrarEvento(dir, 't1', { event: 'b', detalhe: 'x' });
    const eventos = await lerEventos(dir, 't1');
    expect(eventos.map((e) => e.event)).toEqual(['a', 'b']);
    expect(eventos[1]).toMatchObject({ detalhe: 'x' });
  });

  it('pula a última linha incompleta (crash no meio da escrita)', async () => {
    await registrarEvento(dir, 't2', { event: 'ok' });
    await appendFile(join(pastaTarefa(dir, 't2'), 'events.jsonl'), '{"at":"2026-01-01T00:00:00Z","event":"cort');
    const eventos = await lerEventos(dir, 't2');
    expect(eventos.map((e) => e.event)).toEqual(['ok']);
  });

  it('tarefa sem eventos devolve lista vazia', async () => {
    expect(await lerEventos(dir, 'nao-existe')).toEqual([]);
  });
});

describe('tarefas', () => {
  it('cria, atualiza e relê; atualizar tarefa inexistente falha', async () => {
    const t = await criarTarefa(dir, 'mudar cor');
    expect(t.status).toBe('queued');
    const u = await atualizarTarefa(dir, t.id, { status: 'developing', pid: 123 }, 'stage_started');
    expect(u).toMatchObject({ status: 'developing', pid: 123 });
    expect(await lerTarefa(dir, t.id)).toMatchObject({ status: 'developing' });
    expect((await lerEventos(dir, t.id)).map((e) => e.event)).toEqual(['task_created', 'stage_started']);
    await expect(atualizarTarefa(dir, 'nao-existe', { status: 'done' })).rejects.toThrow(/não encontrada/);
  });

  it('listarTarefas ordena da mais recente para a mais antiga', async () => {
    const a = await criarTarefa(dir, 'a', new Date('2026-01-01T10:00:00Z'));
    const b = await criarTarefa(dir, 'b', new Date('2026-01-02T10:00:00Z'));
    expect((await listarTarefas(dir)).map((t) => t.id)).toEqual([b.id, a.id]);
  });

  it('gerarIdTarefa segue o formato AAAAMMDD-HHmm-xxxx', () => {
    expect(gerarIdTarefa(new Date(2026, 10, 9, 14, 38))).toMatch(/^20261109-1438-[0-9a-f]{4}$/);
  });
});

describe('locks', () => {
  it('adquire; segunda tentativa vê o dono; liberar permite nova aquisição', async () => {
    const a = await adquirirLock(dir, 'recurso', { taskId: 't1' });
    expect(a.ok).toBe(true);
    const b = await adquirirLock(dir, 'recurso');
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.dono).toMatchObject({ pid: process.pid, taskId: 't1' });
    expect(await liberarLock(dir, 'recurso')).toBe(true);
    expect((await adquirirLock(dir, 'recurso')).ok).toBe(true);
  });

  it('não libera lock de outro processo', async () => {
    await adquirirLock(dir, 'r');
    expect(await liberarLock(dir, 'r', process.pid + 99999)).toBe(false);
  });

  it('lock órfão por processo morto é removido e substituído', async () => {
    const morto = await pidMorto();
    const orfao: Lock = { nome: 'r', pid: morto, taskId: 'velha', since: new Date().toISOString(), ttlMs: 60_000 };
    await mkdir(join(dir, 'locks'), { recursive: true });
    await writeFile(join(dir, 'locks', 'r.lock'), JSON.stringify(orfao));
    expect(lockOrfao(orfao)).toBe(true);
    const r = await adquirirLock(dir, 'r');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.lock.pid).toBe(process.pid);
  });

  it('lock com TTL vencido é órfão mesmo com o processo vivo', async () => {
    const velho: Lock = { nome: 'r', pid: process.pid, taskId: null, since: new Date(Date.now() - 3_600_000).toISOString(), ttlMs: 1000 };
    await mkdir(join(dir, 'locks'), { recursive: true });
    await writeFile(join(dir, 'locks', 'r.lock'), JSON.stringify(velho));
    expect(lockOrfao(velho)).toBe(true);
    expect((await adquirirLock(dir, 'r')).ok).toBe(true);
  });

  it('lock válido de processo vivo dentro do TTL não é órfão', async () => {
    const vivo: Lock = { nome: 'r', pid: process.pid, taskId: null, since: new Date().toISOString(), ttlMs: 60_000 };
    expect(lockOrfao(vivo)).toBe(false);
    expect(processoVivo(process.pid)).toBe(true);
  });

  it('dois processos disputam o mesmo lock: exatamente um adquire', async () => {
    const worker = fileURLToPath(new URL('../helpers/lock-worker.ts', import.meta.url));
    const rodar = () =>
      new Promise<string>((resolve) => {
        const p = spawn(process.execPath, ['--import', 'tsx', worker, dir, 'disputa', '2000'], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.on('exit', () => resolve(out.trim()));
      });
    const [a, b] = await Promise.all([rodar(), rodar()]);
    expect([a, b].sort()).toEqual(['BUSY', 'OK']);
  }, 60_000);
});
