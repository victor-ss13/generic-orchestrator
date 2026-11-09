import { z } from 'zod';

export const PROVIDERS = ['claude', 'antigravity'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Ordem do esforço, usada para checar `maxEffort >= effort`. */
export const EFFORT_RANK: Record<Effort, number> = { low: 0, medium: 1, high: 2 };

const texto = z.string().min(1);
const tier = z.number().int().min(1).max(6);
const positivo = z.number().int().positive();
const naoNegativo = z.number().int().min(0);

export const fallbackSchema = z
  .object({
    provider: z.enum(PROVIDERS),
    model: texto,
    on: z.array(texto).min(1),
  })
  .strict();

// `effort` e `maxEffort` aceitam null (ex.: Claude, fora da escada de esforço nesta fase).
export const ladderEntrySchema = z
  .object({
    tier,
    provider: z.enum(PROVIDERS),
    model: texto,
    effort: z.enum(EFFORTS).nullish(),
    maxEffort: z.enum(EFFORTS).nullish(),
    fallback: fallbackSchema.optional(),
  })
  .strict();

const classifierSchema = z
  .object({
    provider: z.enum(PROVIDERS),
    model: texto,
    effort: z.enum(EFFORTS).nullish(),
    timeoutMs: positivo,
  })
  .strict();

const routingSchema = z
  .object({
    defaultTier: tier,
    floors: z.object({ needsSchemaChange: tier, crossRepo: tier }).strict(),
    escalateAfterIteration: positivo,
  })
  .strict();

const pipelineSchema = z.object({ maxIterations: positivo }).strict();

const timeoutsSchema = z
  .object({
    plannerMs: positivo,
    developerMs: positivo,
    reviewerMs: positivo,
    testerMs: positivo,
  })
  .strict();

const quotaSchema = z.object({ defaultCooldownMin: positivo }).strict();

/** Numeração das seções do PLANO (PIPELINE_RULES §6): configurável e tolerante. */
export const planSectionsSchema = z
  .object({
    alterar: positivo,
    criar: positivo,
    impactoBd: positivo,
    criteriosAceite: positivo,
    estrategiaTestes: positivo,
    foraDeEscopo: positivo,
  })
  .strict();

const retriesSchema = z
  .object({
    overloaded: naoNegativo,
    timeout: naoNegativo,
    badOutput: naoNegativo,
  })
  .strict();

/** Conteúdo de config/defaults.json (núcleo genérico). */
export const defaultsSchema = z
  .object({
    ladder: z.array(ladderEntrySchema).min(1),
    classifier: classifierSchema,
    routing: routingSchema,
    pipeline: pipelineSchema,
    timeouts: timeoutsSchema,
    quota: quotaSchema,
    retries: retriesSchema,
    planSections: planSectionsSchema,
  })
  .strict();

const papel = z
  .object({
    claude: z.object({ instruction: texto }).strict(),
    antigravity: z.object({ instruction: texto }).strict(),
  })
  .strict();

const repoSchema = z
  .object({
    shared: texto,
    worktrees: z.object({ claude: texto, antigravity: texto }).strict(),
  })
  .strict();

/**
 * orchestra.config.json do workspace. Seções de `defaults` podem ser sobrescritas
 * parcialmente (merge feito em load.ts).
 */
export const workspaceSchema = z
  .object({
    $schema: z.string().optional(),
    name: texto,
    root: texto,
    stateDir: texto.default('.orchestra'),
    agentCwd: texto.default('.'),
    bins: z
      .object({ claude: texto.default('claude'), agy: texto.default('agy') })
      .strict()
      .default({ claude: 'claude', agy: 'agy' }),
    repos: z.record(texto, repoSchema),
    access: z
      .object({
        sharedRequiresAuthorization: z.boolean().default(true),
        forbidOppositeSuffix: z.boolean().default(true),
      })
      .strict()
      .default({ sharedRequiresAuthorization: true, forbidOppositeSuffix: true }),
    roles: z
      .object({ planner: papel, developer: papel, reviewer: papel, tester: papel })
      .strict(),
    testPathGlobs: z.array(texto).default([]),
    resources: z
      .record(texto, z.object({ exclusive: z.boolean().default(true) }).strict())
      .default({}),
    schemaRepos: z.array(texto).default([]),
    classifierContext: z.string().optional(),

    // Sobrescritas parciais dos defaults.
    ladder: z.array(ladderEntrySchema).min(1).optional(),
    classifier: classifierSchema.partial().optional(),
    routing: routingSchema
      .partial()
      .extend({ floors: z.object({ needsSchemaChange: tier, crossRepo: tier }).partial().strict().optional() })
      .optional(),
    pipeline: pipelineSchema.partial().optional(),
    timeouts: timeoutsSchema.partial().optional(),
    quota: quotaSchema.partial().optional(),
    retries: retriesSchema.partial().optional(),
    planSections: planSectionsSchema.partial().optional(),
  })
  .strict();

export type DefaultsConfig = z.infer<typeof defaultsSchema>;
export type WorkspaceConfig = z.infer<typeof workspaceSchema>;
export type LadderEntry = z.infer<typeof ladderEntrySchema>;
export type RepoConfig = z.infer<typeof repoSchema>;
