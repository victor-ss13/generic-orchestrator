import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adquirirLock, lerLock, liberarLock, nomeArquivoLock } from '../../src/core/locks.js';
import { usarTimeouts } from '../helpers/timeouts.js';

usarTimeouts('lento');

/** Pendência 8 (M8): leitura concorrente do lock nunca vê arquivo vazio/parcial; exclusão mútua com processos reais. */
const WORKER = fileURLToPath(new URL('../helpers/lock-stress-worker.ts', import.meta.url));
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-stress-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Contadores {
  adquiridos: number;
  ocupados: number;
  violacoesExclusao: number;
  leiturasCruas: number;
  leiturasInvalidas: number;
  lerLockInvalidos: number;
  erros: string[];
}

function rodarWorker(stateDir: string, nome: string, iteracoes: number, id: number): Promise<Contadores> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', WORKER, stateDir, nome, String(iteracoes), String(id)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`worker ${id} saiu com ${code}: ${err}`));
      resolve(JSON.parse(out.trim().split('\n').pop()!) as Contadores);
    });
  });
}

describe('lock: estresse com processos reais', () => {
  it('8 processos disputando: exclusão mútua preservada e nenhuma leitura vazia/parcial', async () => {
    const stateDir = join(dir, 'a');
    const resultados = await Promise.all(Array.from({ length: 8 }, (_, i) => rodarWorker(stateDir, 'migrations:app', 40, i)));
    const soma = (k: Exclude<keyof Contadores, 'erros'>) => resultados.reduce((s, r) => s + r[k], 0);
    const errosDosWorkers = resultados.flatMap((r) => r.erros);
    expect(errosDosWorkers, `exceções nos workers: ${JSON.stringify(errosDosWorkers)}`).toEqual([]); // nenhuma exceção em nenhum worker
    expect(soma('violacoesExclusao')).toBe(0);
    expect(soma('leiturasInvalidas')).toBe(0);
    expect(soma('lerLockInvalidos')).toBe(0);
    expect(soma('adquiridos')).toBeGreaterThan(0);
    expect(soma('ocupados')).toBeGreaterThan(0); // houve disputa de verdade
    expect(soma('leiturasCruas')).toBeGreaterThan(50); // e leituras concorrentes de verdade
    // nenhum lock nem temporário sobrando
    expect(await readdir(join(stateDir, 'locks'))).toEqual([]);
  }, 120_000);
});

describe('lock: arquivo ilegível', () => {
  it('lock vazio RECENTE (publicação em curso) não é tratado como órfão: continua ocupado', async () => {
    const stateDir = join(dir, 'b');
    await mkdir(join(stateDir, 'locks'), { recursive: true });
    const arq = join(stateDir, 'locks', nomeArquivoLock('x'));
    await writeFile(arq, '');
    const r = await adquirirLock(stateDir, 'x', { taskId: 't' });
    expect(r.ok).toBe(false);
    expect(await lerLock(stateDir, 'x')).toBeUndefined();
  });

  it('lock válido de dono vivo continua válido e só o dono libera', async () => {
    const stateDir = join(dir, 'c');
    const a = await adquirirLock(stateDir, 'y', { taskId: 't1' });
    expect(a.ok).toBe(true);
    expect((await adquirirLock(stateDir, 'y', { taskId: 't2' })).ok).toBe(false);
    expect(await liberarLock(stateDir, 'y', 999_999_999)).toBe(false);
    expect(await liberarLock(stateDir, 'y')).toBe(true);
  });
});

describe('lock: várias tarefas no MESMO processo (scheduler)', () => {
  it('liberar com taskId não solta o lock de outra tarefa do mesmo pid', async () => {
    const stateDir = join(dir, 'd');
    expect((await adquirirLock(stateDir, 'migrations:app', { taskId: 'A' })).ok).toBe(true);
    expect(await liberarLock(stateDir, 'migrations:app', process.pid, 'B')).toBe(false); // B não é a dona
    expect((await lerLock(stateDir, 'migrations:app'))?.taskId).toBe('A');
    expect(await liberarLock(stateDir, 'migrations:app', process.pid, 'A')).toBe(true);
  });
});

describe('pendência 30: ENOENT ao criar o lock = remoção concorrente da pasta de estado (isolamento), não corrida do lock', () => {
  it('controle: aquisições concorrentes SEM remoção nunca falham e há um único dono por lock', async () => {
    const stateDir = join(dir, 'controle');
    await mkdir(join(stateDir, 'locks'), { recursive: true });
    const resultados = await Promise.all(Array.from({ length: 120 }, (_, i) => adquirirLock(stateDir, `l${i % 6}`, { taskId: `t${i}` }).then((r) => ({ nome: `l${i % 6}`, ok: r.ok, id: `t${i}` }))));
    for (let n = 0; n < 6; n++) expect(resultados.filter((r) => r.nome === `l${n}` && r.ok), `l${n}`).toHaveLength(1);
  });

  it('com a pasta de estado removida no meio da operação, os únicos erros possíveis são de pasta sumida (ENOENT; no Windows também EPERM/EBUSY/EACCES): nada de outro tipo nem lock corrompido', async () => {
    const raiz = join(dir, 'remocao');
    const stateDir = join(raiz, '.orchestra');
    const codigos = new Set<string>();
    let falhas = 0;
    for (let i = 0; i < 150; i++) {
      await mkdir(join(stateDir, 'locks'), { recursive: true });
      const p = adquirirLock(stateDir, 'lanes').catch((e: NodeJS.ErrnoException) => {
        falhas++;
        codigos.add(`${e.code}/${e.syscall}`);
      });
      if (i % 2 === 0) await new Promise((r) => setImmediate(r));
      await rm(stateDir, { recursive: true, force: true }).catch(() => undefined); // ENOTEMPTY possível: a limpeza também compete
      await p;
    }
    await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
    // (a janela existe e costuma dar dezenas de falhas, mas não se afirma que ocorra: seria um teste intermitente.)
    // Só erros de "a pasta sumiu": ENOENT (pasta ou temporário já removido) e, no Windows, EPERM/EBUSY/EACCES ao abrir ou
    // publicar dentro de uma pasta em remoção ("delete pending"). Qualquer outro código seria defeito do lock.
    const SUMIU = /^(ENOENT|EPERM|EBUSY|EACCES)\/(open|link|mkdir|unlink)$/;
    expect([...codigos].filter((c) => !SUMIU.test(c)), `falhas=${falhas}`).toEqual([]);
  });
});
