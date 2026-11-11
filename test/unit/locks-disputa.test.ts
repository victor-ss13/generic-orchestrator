import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Pendência 30 (corrida no produto): sob disputa, `link` pode falhar com EEXIST (alguém tem o lock) e, ao ler, o dono já
 * liberou (arquivo ausente). Isso é "ocupado/liberado no meio", não erro: `adquirirLock` não pode lançar nem desistir
 * depois de 3 voltas. O `link` é simulado de forma determinística (nenhum processo concorrente de verdade).
 */
const sim = vi.hoisted(() => ({ falhasLink: 0, chamadasLink: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    link: async (de: string, para: string) => {
      sim.chamadasLink++;
      if (sim.falhasLink > 0) {
        sim.falhasLink--;
        throw Object.assign(new Error('EEXIST: file already exists, link'), { code: 'EEXIST', syscall: 'link' });
      }
      return real.link(de, para);
    },
  };
});

const { adquirirLock, liberarLock } = await import('../../src/core/locks.js');

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orch-disputa-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  sim.falhasLink = 0;
  sim.chamadasLink = 0;
});

describe('adquirirLock sob disputa: o lock aparece (EEXIST) e some (liberado) antes da leitura', () => {
  it('controle: sem disputa adquire na primeira tentativa', async () => {
    const r = await adquirirLock(join(dir, 'c'), 'migrations:app', { taskId: 't' });
    expect(r.ok).toBe(true);
    expect(sim.chamadasLink).toBe(1);
  });

  it('5 voltas seguidas de "existia e sumiu": continua tentando e ADQUIRE (antes lançava "não foi possível adquirir")', async () => {
    sim.falhasLink = 5;
    const r = await adquirirLock(join(dir, 'a'), 'migrations:app', { taskId: 't' });
    expect(r.ok).toBe(true);
    expect(sim.chamadasLink).toBe(6);
    expect(await liberarLock(join(dir, 'a'), 'migrations:app')).toBe(true);
  });

  it('disputa que não acaba nunca: devolve "ocupado" (ok:false, dono desconhecido), NUNCA lança', async () => {
    sim.falhasLink = 10_000;
    const r = await adquirirLock(join(dir, 'b'), 'migrations:app', { taskId: 't' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.dono.pid).toBe(0); // dono desconhecido: o chamador trata como ocupado
    expect(sim.chamadasLink).toBeLessThan(200); // limitado: não gira para sempre
  });
});
