import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ResolvedConfig } from '../config/load.js';
import type { Provider, RunResult, ErrorKind } from '../providers/provider.js';

/** Schema da resposta do classificador (02 §5). */
export const SCHEMA_CLASSIFICADOR = {
  type: 'object',
  required: ['tier', 'repos', 'needsSchemaChange', 'crossRepo', 'rationale'],
  properties: {
    tier: { type: 'integer', minimum: 1, maximum: 7 },
    repos: { type: 'array', items: { type: 'string' } },
    needsSchemaChange: { type: 'boolean' },
    crossRepo: { type: 'boolean' },
    rationale: { type: 'string', maxLength: 400 },
  },
  additionalProperties: false,
} as const;

export const ClassificacaoSchema = z
  .object({
    tier: z.number().int().min(1).max(7),
    repos: z.array(z.string()),
    needsSchemaChange: z.boolean(),
    crossRepo: z.boolean(),
    rationale: z.string().max(400),
  })
  .strict();

export type OrigemTier = 'modelo' | 'forcado' | 'fallback';

export interface ResultadoClassificacao {
  /** Tier final, depois dos pisos. */
  tier: number;
  origem: OrigemTier;
  repos: string[];
  needsSchemaChange: boolean;
  crossRepo: boolean;
  rationale: string;
  /** Tier devolvido pelo modelo, antes dos pisos (quando houve chamada). */
  tierModelo?: number;
  pisosAplicados: string[];
  reposDescartados: string[];
  reprompts: number;
  motivoFallback?: string;
}

/** Erros que justificam reprompt (a resposta veio, mas não obedece ao formato). Os demais caem direto no fallback. */
const REPROMPT_POR: ReadonlySet<ErrorKind> = new Set<ErrorKind>(['bad-output']);

/**
 * Monta o prompt do classificador. Não lê arquivos: só classifica.
 * A régua de tiers é PROVISÓRIA (02 §5); ajustar com as amostras do M4.
 */
export function montarPrompt(descricao: string, cfg: Pick<ResolvedConfig, 'classifierContext' | 'repos'>): string {
  const repos = Object.keys(cfg.repos);
  return [
    'Você é o classificador de tarefas do orquestrador. Não execute nada e não leia arquivos: apenas classifique.',
    cfg.classifierContext ? `Contexto do projeto: ${cfg.classifierContext}` : '',
    `Repositórios lógicos conhecidos: ${repos.length > 0 ? repos.join(', ') : '(nenhum)'}`,
    'Régua de complexidade (tier): 1 = simples (Claude Haiku); 2 = trivial (Gemini Flash); 3 = moderado (Claude Sonnet via agy);',
    '4 = moderado a alto (Gemini Hydrogen); 5 = alto ou cross-repo (Claude Sonnet); 6 = alto/complexo (Gemini Argon);',
    '7 = refatoração arquitetural ou risco crítico (Claude Opus).',
    `Tarefa: ${descricao}`,
    'Responda SOMENTE um JSON com os campos tier, repos, needsSchemaChange, crossRepo e rationale (até 400 caracteres).',
  ]
    .filter((l) => l.length > 0)
    .join('\n');
}

function tentarJson(texto: string): unknown {
  try {
    return JSON.parse(texto.trim());
  } catch {
    return undefined;
  }
}

/** Aplica pisos (máximo entre o tier do modelo e cada piso ativado). Registra o que foi aplicado. */
export function aplicarPisos(
  tierModelo: number,
  flags: { needsSchemaChange: boolean; crossRepo: boolean },
  pisos: { needsSchemaChange: number; crossRepo: number },
): { tier: number; aplicados: string[] } {
  let tier = tierModelo;
  const aplicados: string[] = [];
  if (flags.needsSchemaChange && tier < pisos.needsSchemaChange) {
    tier = pisos.needsSchemaChange;
    aplicados.push(`needsSchemaChange ⇒ tier ≥ ${pisos.needsSchemaChange}`);
  }
  if (flags.crossRepo && tier < pisos.crossRepo) {
    tier = pisos.crossRepo;
    aplicados.push(`crossRepo ⇒ tier ≥ ${pisos.crossRepo}`);
  }
  return { tier, aplicados };
}

export interface OpcoesClassificar {
  descricao: string;
  cfg: ResolvedConfig;
  provider: Provider;
  /** `--tier` do usuário: vence a classificação e pula a chamada (01 §4). */
  tierForcado?: number;
  /** Cancelamento (encerramento do scheduler / Ctrl+C). */
  signal?: AbortSignal;
}

/**
 * Classifica uma tarefa. Fluxo: `--tier` forçado (sem chamada) → chamada com schema →
 * validação → 1 reprompt se o formato falhar → fallback para `routing.defaultTier`.
 * Pisos e filtro de repos são sempre aplicados pelo código, nunca confiados ao modelo.
 */
export async function classificar(opts: OpcoesClassificar): Promise<ResultadoClassificacao> {
  const { cfg, provider } = opts;

  if (opts.tierForcado !== undefined) {
    return {
      tier: opts.tierForcado,
      origem: 'forcado',
      repos: [],
      needsSchemaChange: false,
      crossRepo: false,
      rationale: 'tier forçado pelo usuário',
      pisosAplicados: [],
      reposDescartados: [],
      reprompts: 0,
    };
  }

  // Cwd neutro e sem repositórios (02 §5): pasta vazia dentro do stateDir.
  const cwd = join(cfg.stateDir, 'classifier-cwd');
  const rawDir = join(cfg.stateDir, 'classifier');
  mkdirSync(cwd, { recursive: true });

  let prompt = montarPrompt(opts.descricao, cfg);
  let reprompts = 0;
  let motivo = 'resposta não obedeceu ao schema';

  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    const r: RunResult = await provider.run({
      model: cfg.classifier.model,
      effort: cfg.classifier.effort ?? null,
      role: 'classifier',
      prompt,
      cwd,
      mode: 'plan',
      timeoutMs: cfg.classifier.timeoutMs,
      jsonSchema: SCHEMA_CLASSIFICADOR,
      rawDir,
      rawName: `tentativa-${tentativa}`,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!r.ok) {
      if (r.error && REPROMPT_POR.has(r.error.kind) && tentativa === 1) {
        motivo = r.error.message;
        reprompts++;
        prompt = montarReprompt(prompt, motivo);
        continue;
      }
      return fallback(cfg, r.error?.message ?? 'erro desconhecido', reprompts);
    }

    const candidato = r.structured ?? tentarJson(r.text);
    const validado = ClassificacaoSchema.safeParse(candidato);
    if (validado.success) {
      return finalizar(cfg, validado.data, reprompts);
    }
    motivo = validado.error.issues.map((i) => `${i.path.join('.') || 'raiz'}: ${i.message}`).join('; ');
    if (tentativa === 1) {
      reprompts++;
      prompt = montarReprompt(prompt, motivo);
    }
  }
  return fallback(cfg, motivo, reprompts);
}

function montarReprompt(promptOriginal: string, motivo: string): string {
  return `${promptOriginal}\n\nSua resposta anterior não atendeu ao schema (${motivo}). Responda novamente apenas com o JSON pedido.`;
}

function fallback(cfg: ResolvedConfig, motivo: string, reprompts: number): ResultadoClassificacao {
  return {
    tier: cfg.routing.defaultTier,
    origem: 'fallback',
    repos: [],
    needsSchemaChange: false,
    crossRepo: false,
    rationale: `classificação indisponível; usado o tier padrão ${cfg.routing.defaultTier}`,
    pisosAplicados: [],
    reposDescartados: [],
    reprompts,
    motivoFallback: motivo,
  };
}

function finalizar(
  cfg: ResolvedConfig,
  c: z.infer<typeof ClassificacaoSchema>,
  reprompts: number,
): ResultadoClassificacao {
  const conhecidos = new Set(Object.keys(cfg.repos));
  const unicos = [...new Set(c.repos)];
  const repos = unicos.filter((r) => conhecidos.has(r));
  const reposDescartados = unicos.filter((r) => !conhecidos.has(r));
  const { tier, aplicados } = aplicarPisos(c.tier, c, cfg.routing.floors);
  return {
    tier,
    origem: 'modelo',
    repos,
    needsSchemaChange: c.needsSchemaChange,
    crossRepo: c.crossRepo,
    rationale: c.rationale,
    tierModelo: c.tier,
    pisosAplicados: aplicados,
    reposDescartados,
    reprompts,
  };
}
