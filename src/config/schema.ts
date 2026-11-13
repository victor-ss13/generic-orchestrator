import { z } from 'zod';
import { padraoEhValido } from '../providers/padroes.js';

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
const regexTexto = z.string().min(1).refine(padraoEhValido, { message: 'expressão regular inválida' });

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
    /**
     * Teto de tier por pista (ferramenta). Se a escalada (ou o fallback, ou a rota inicial) passaria do teto, o run
     * para com `needs_user: tier_ceiling` ANTES da chamada acima do limite. Sem a chave da pista = sem teto.
     * A flag `--max-tier` do `run` vale junto (vence o mais restritivo).
     */
    maxTierByLane: z.object({ claude: tier, antigravity: tier }).partial().strict().optional(),
  })
  .strict();

const pipelineSchema = z
  .object({
    maxIterations: positivo,
    /** TEST STATUS: PASSED com critérios `[ ]` em aberto no TEST REPORT é inconsistência (reprompt e, persistindo, needs_user). */
    strictAcceptanceCriteria: z.boolean(),
    /**
     * Padrões (regex, sem diferenciar caixa) de critérios de aceite que o Tester não consegue verificar com os comandos
     * permitidos (ex.: BOM/bytes/encoding). Se a seção de critérios do PLANO casar com algum, o Planner recebe um
     * reprompt; persistindo, `needs_user: unverifiable_criteria`. Lista vazia desliga a checagem.
     */
    unverifiableCriteriaPatterns: z.array(regexTexto),
    /**
     * Plano × diff por pista (pendência 18): depois do Developer, compara os arquivos alterados na worktree com os
     * previstos no PLANO (seções 3 e 4; testes sempre aceitos). `warn` (padrão): evento `plan_diff_mismatch` e lista no
     * handoff do Reviewer; `block`: `needs_user: plan_diff_mismatch`; `off`: não compara.
     */
    planDiffCheck: z.enum(['warn', 'block', 'off']),
    /** Avisa (`eol_mismatch`, sem bloquear) quando linhas adicionadas pelo Developer usam EOL diferente do resto do arquivo. */
    eolCheck: z.boolean(),
  })
  .strict();

/** Retenção do estado do orquestrador (`orchestra prune`): só registros de dry-run e patches de segurança de tarefas terminais. */
const retentionSchema = z
  .object({
    /** Idade mínima, em dias, para um registro de dry-run ser apagado pelo `prune --apply`. */
    dryRunDays: z.number().int().min(0),
    /** Idade mínima, em dias, para um patch de segurança de tarefa terminal ser apagado. */
    safetyPatchDays: z.number().int().min(0),
  })
  .strict();

/** Limites de segurança operacional. */
const limitsSchema = z
  .object({
    /** Disjuntor: negações de permissão somadas numa iteração acima disso param a tarefa (needs_user: permission_denials). */
    maxPermissionDenialsPerIteration: z.number().int().min(0),
    /**
     * Quebra-loop: o Tester (e o Reviewer) falhar N vezes seguidas pelo MESMO motivo (ver core/limites.ts) para o run com
     * `needs_user: repeated_failure`, sem nova iteração. 0 desliga; 1 não faz sentido (valores válidos: 0 ou >= 2).
     */
    maxRepeatedFailure: z.number().int().min(0).refine((n) => n !== 1, { message: 'use 0 (desligado) ou um valor >= 2' }),
    /**
     * Teto de chamadas reais por run e por ferramenta (conta cada chamada, inclusive reprompts, retentativas e o
     * classificador). Ao chegar no teto, `needs_user: call_cap` ANTES da chamada que o ultrapassaria. {} = sem teto.
     * A flag `--max-calls` do `run` vale junto (vence o mais restritivo).
     */
    maxRealCallsPerRun: z.object({ claude: positivo, antigravity: positivo }).partial().strict(),
  })
  .strict();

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
    /** Backoff exponencial do overloaded: base * 2^(n-1), com jitter, limitado por backoffMaxMs. */
    backoffBaseMs: positivo,
    backoffMaxMs: positivo,
    /** Teto global de tentativas (1 chamada + retentativas de qualquer tipo) por chamada de papel. */
    maxAttemptsPerCall: positivo,
  })
  .strict();

const listaRegex = z.array(regexTexto);

const padroesProviderSchema = z
  .object({ quota: listaRegex, 'rate-limit': listaRegex, overloaded: listaRegex, auth: listaRegex })
  .strict();

/** Padrões de erro por provider (M9). No workspace, as listas são ACRESCENTADAS às dos defaults. */
export const errorPatternsSchema = z.object({ claude: padroesProviderSchema, antigravity: padroesProviderSchema }).strict();

export const formatoResetSchema = z
  .object({
    pattern: regexTexto,
    kind: z.enum(['iso', 'segundos', 'minutos', 'horas', 'hora12', 'hora24']),
  })
  .strict();

const mensagemPorProvider = z.object({ claude: texto, antigravity: texto }).strict();
/** Mensagens ao usuário (PT-BR). Placeholders: {id} (tarefa), {bin} (executável), {erro} (mensagem da CLI). */
export const messagesSchema = z.object({ auth: mensagemPorProvider, cliMissing: mensagemPorProvider }).strict();

/** Conteúdo de config/defaults.json (núcleo genérico). */
export const defaultsSchema = z
  .object({
    ladder: z.array(ladderEntrySchema).min(1),
    classifier: classifierSchema,
    routing: routingSchema,
    pipeline: pipelineSchema,
    limits: limitsSchema,
    retention: retentionSchema,
    timeouts: timeoutsSchema,
    quota: quotaSchema,
    retries: retriesSchema,
    planSections: planSectionsSchema,
    errorPatterns: errorPatternsSchema,
    resetAtFormats: z.array(formatoResetSchema),
    messages: messagesSchema,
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
    /** Solution .NET, relativa à raiz da worktree. Habilita `dotnet build/test <caminho absoluto>` na allow-list do Claude. */
    solution: texto.optional(),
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
        /**
         * Guarda cruzada: com a OUTRA pista ociosa, o scope guard tira snapshot (somente leitura) das worktrees dela
         * antes e depois de cada chamada de agente; qualquer diferença é violação. Desligada por padrão.
         */
        crossLaneGuard: z.boolean().default(false),
      })
      .strict()
      .default({ sharedRequiresAuthorization: true, forbidOppositeSuffix: true, crossLaneGuard: false }),
    /** Branch esperada nas worktrees de cada pista (ex.: tasks/claude), conferida antes de ocupar a pista. */
    laneBranches: z.object({ claude: texto, antigravity: texto }).strict().optional(),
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
    limits: limitsSchema.partial().optional(),
    retention: retentionSchema.partial().optional(),
    timeouts: timeoutsSchema.partial().optional(),
    quota: quotaSchema.partial().optional(),
    retries: retriesSchema.partial().optional(),
    planSections: planSectionsSchema.partial().optional(),
    errorPatterns: z
      .object({
        claude: padroesProviderSchema.partial().optional(),
        antigravity: padroesProviderSchema.partial().optional(),
      })
      .strict()
      .optional(),
    resetAtFormats: z.array(formatoResetSchema).optional(),
    messages: z
      .object({
        auth: mensagemPorProvider.partial().optional(),
        cliMissing: mensagemPorProvider.partial().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type DefaultsConfig = z.infer<typeof defaultsSchema>;
export type WorkspaceConfig = z.infer<typeof workspaceSchema>;
export type LadderEntry = z.infer<typeof ladderEntrySchema>;
export type RepoConfig = z.infer<typeof repoSchema>;
