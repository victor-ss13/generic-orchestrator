import { appendFile, lstat, readdir, realpath, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import { lerPistas } from './lanes.js';
import { lerTarefa, type EstadoTarefa } from './state.js';

/**
 * Retenção do estado do orquestrador (pendências 10 e 29): `prune` apaga, SÓ dentro de `<stateDir>/runs`:
 * - registros de dry-run (tarefa `dryRun: true`, terminal) mais antigos que `retention.dryRunDays`;
 * - patches de segurança (`runs/<id>/safety/<patch>`) de tarefas TERMINAIS mais antigos que `retention.safetyPatchDays`.
 * Nunca toca em tarefa não terminal (inclusive `blocked`/`needs_user`, que podem ser retomadas), em tarefa que segura uma
 * pista, em link simbólico nem em nada cujo caminho real saia de `runs/`. Por padrão só mostra a prévia.
 */

/** Estados terminais: a tarefa não será retomada. `blocked` e `needs_user` NÃO são terminais (o `resume` as retoma). */
const TERMINAIS: ReadonlySet<EstadoTarefa> = new Set<EstadoTarefa>(['done', 'failed', 'cancelled']);
const DIA_MS = 24 * 60 * 60 * 1000;

export type TipoPrune = 'dry_run' | 'safety_patch';

export interface ItemPrune {
  tipo: TipoPrune;
  tarefa: string;
  caminho: string;
  bytes: number;
  idadeDias: number;
  motivo: string;
}

export interface Ignorado {
  caminho: string;
  motivo: string;
}

export interface PlanoPrune {
  itens: ItemPrune[];
  ignorados: Ignorado[];
  dryRunDias: number;
  patchDias: number;
}

export interface OpcoesPrune {
  dryRunDias?: number;
  patchDias?: number;
  /** Relógio injetável (ms). */
  agora?: number;
}

/** Tamanho em bytes de um diretório (sem seguir links simbólicos). */
async function tamanho(caminho: string): Promise<number> {
  const st = await lstat(caminho);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const nome of await readdir(caminho)) total += await tamanho(join(caminho, nome));
  return total;
}

/** O caminho REAL está dentro de `base` (e não é a própria base)? Resolve links simbólicos antes de comparar. */
async function dentroDe(caminho: string, base: string): Promise<boolean> {
  try {
    const real = await realpath(caminho);
    return real.startsWith(base + sep) && real !== base;
  } catch {
    return false;
  }
}

/** Valida o candidato: existe, não é link simbólico e o caminho real fica dentro de `runs/`. Devolve o motivo da recusa, ou undefined. */
async function recusa(caminho: string, runsReal: string): Promise<string | undefined> {
  let st;
  try {
    st = await lstat(caminho);
  } catch {
    return 'não existe';
  }
  if (st.isSymbolicLink()) return 'link simbólico (não seguido)';
  if (!(await dentroDe(caminho, runsReal))) return 'fora de runs/ (caminho real)';
  return undefined;
}

/** Prévia do que o `prune` apagaria. Somente leitura. */
export async function planejarPrune(cfg: ResolvedConfig, opts: OpcoesPrune = {}): Promise<PlanoPrune> {
  const agora = opts.agora ?? Date.now();
  const dryRunDias = opts.dryRunDias ?? cfg.retention.dryRunDays;
  const patchDias = opts.patchDias ?? cfg.retention.safetyPatchDays;
  const plano: PlanoPrune = { itens: [], ignorados: [], dryRunDias, patchDias };

  const runs = join(cfg.stateDir, 'runs');
  let runsReal: string;
  try {
    runsReal = await realpath(runs);
  } catch {
    return plano; // sem runs/: nada a fazer
  }
  const pistas = await lerPistas(cfg);
  const seguramPista = new Set(Object.values(pistas.lanes).map((p) => p.taskId).filter((x): x is string => !!x));

  for (const nome of (await readdir(runs)).sort()) {
    const dir = join(runs, nome);
    const motivoRecusa = await recusa(dir, runsReal);
    if (motivoRecusa) {
      plano.ignorados.push({ caminho: dir, motivo: motivoRecusa });
      continue;
    }
    const t = await lerTarefa(cfg.stateDir, nome);
    if (!t) {
      plano.ignorados.push({ caminho: dir, motivo: 'sem task.json legível' });
      continue;
    }
    if (!TERMINAIS.has(t.status)) {
      plano.ignorados.push({ caminho: dir, motivo: `tarefa não terminal (${t.status})` });
      continue;
    }
    if (seguramPista.has(t.id)) {
      plano.ignorados.push({ caminho: dir, motivo: 'a tarefa ainda segura uma pista' });
      continue;
    }
    const idadeDiasTarefa = (agora - Date.parse(t.updatedAt)) / DIA_MS;

    if (t.dryRun === true) {
      if (idadeDiasTarefa >= dryRunDias) {
        plano.itens.push({ tipo: 'dry_run', tarefa: t.id, caminho: dir, bytes: await tamanho(dir), idadeDias: Math.floor(idadeDiasTarefa), motivo: `registro de dry-run com ${Math.floor(idadeDiasTarefa)} dia(s) (limite ${dryRunDias})` });
      }
      continue;
    }

    const safety = join(dir, 'safety');
    let patches: string[] = [];
    try {
      patches = (await readdir(safety)).sort();
    } catch {
      continue; // sem patches
    }
    for (const p of patches) {
      const caminho = join(safety, p);
      const r = await recusa(caminho, runsReal);
      if (r) {
        plano.ignorados.push({ caminho, motivo: r });
        continue;
      }
      const st = await lstat(caminho);
      const idade = (agora - st.mtimeMs) / DIA_MS;
      if (idade >= patchDias) {
        plano.itens.push({ tipo: 'safety_patch', tarefa: t.id, caminho, bytes: await tamanho(caminho), idadeDias: Math.floor(idade), motivo: `patch de segurança com ${Math.floor(idade)} dia(s) (limite ${patchDias}) de tarefa terminal (${t.status})` });
      }
    }
  }
  return plano;
}

export interface ResultadoPrune {
  apagados: ItemPrune[];
  falhas: Array<{ item: ItemPrune; erro: string }>;
}

/**
 * Apaga os itens do plano e registra cada um em `<stateDir>/prune.log` (JSONL). Revalida cada caminho imediatamente antes
 * de apagar (o estado pode ter mudado desde a prévia): uma recusa vira falha, nunca remoção.
 */
export async function aplicarPrune(cfg: ResolvedConfig, itens: ItemPrune[], agora: number = Date.now()): Promise<ResultadoPrune> {
  const resultado: ResultadoPrune = { apagados: [], falhas: [] };
  const runs = join(cfg.stateDir, 'runs');
  let runsReal: string;
  try {
    runsReal = await realpath(runs);
  } catch {
    return resultado;
  }
  for (const item of itens) {
    const r = await recusa(item.caminho, runsReal);
    if (r) {
      resultado.falhas.push({ item, erro: r });
      continue;
    }
    // a tarefa precisa continuar terminal e fora das pistas
    const t = await lerTarefa(cfg.stateDir, item.tarefa);
    if (!t || !TERMINAIS.has(t.status)) {
      resultado.falhas.push({ item, erro: 'a tarefa deixou de ser terminal' });
      continue;
    }
    try {
      await rm(item.caminho, { recursive: true, force: false });
      resultado.apagados.push(item);
      await appendFile(join(cfg.stateDir, 'prune.log'), JSON.stringify({ at: new Date(agora).toISOString(), ...item }) + '\n', 'utf8');
    } catch (e) {
      resultado.falhas.push({ item, erro: (e as Error).message });
    }
  }
  return resultado;
}

/** Linhas de texto para o terminal: prévia ou resultado. */
export function linhasPrune(plano: PlanoPrune, resultado?: ResultadoPrune): string[] {
  const mb = (b: number) => (b / (1024 * 1024)).toFixed(2);
  const out: string[] = [`Política: dry-runs com ${plano.dryRunDias}+ dia(s); patches de segurança de tarefas terminais com ${plano.patchDias}+ dia(s).`];
  const itens = resultado ? resultado.apagados : plano.itens;
  if (plano.itens.length === 0) out.push('Nada a apagar.');
  for (const i of itens) out.push(`  ${resultado ? 'apagado' : 'apagaria'}: ${i.tipo}  tarefa ${i.tarefa}  ${mb(i.bytes)} MB  ${i.idadeDias} dia(s)  ${i.caminho}`);
  for (const f of resultado?.falhas ?? []) out.push(`  NÃO apagado: ${f.item.caminho} (${f.erro})`);
  const total = itens.reduce((n, i) => n + i.bytes, 0);
  out.push(resultado ? `${resultado.apagados.length} item(ns) apagado(s), ${mb(total)} MB liberados (registro em prune.log).` : `${plano.itens.length} item(ns), ${mb(total)} MB. Nada foi apagado (prévia): rode com --apply para apagar.`);
  if (plano.ignorados.length > 0) out.push(`(${plano.ignorados.length} item(ns) protegido(s)/ignorado(s): tarefa não terminal, pista ocupada, link simbólico ou fora de runs/)`);
  return out;
}
