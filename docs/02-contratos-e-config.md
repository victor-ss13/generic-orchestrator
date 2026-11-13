# 02 — Contratos e configuração

> Itens marcados **[VALIDAR M0]** dependem de comportamento real das CLIs ainda não verificado.

## 1. Invocação das CLIs

### Claude Code
```
claude -p --model <haiku|sonnet|opus|id> \
       --permission-mode <plan|acceptEdits|auto> \
       --output-format json --permission-prompts none \
       [--json-schema <schema>] [--allowedTools "<...>"] [--settings <json-ou-arquivo>] [--restricted] \
       [--fallback-model <m>]            # só para modelo sobrecarregado/indisponível; NÃO cobre cota do Antigravity
       [--agent <nome>]                  # opcional, se houver subagente definido
```
- **Validado no M0 (versão 2.1.319):** `--max-turns` **não existe** nesta versão (removido do contrato).
  `--permission-prompts none` é usado em todos os casos, para que qualquer permissão pedida seja negada em vez de travar.
- Prompt por **stdin: funciona** (C04): `claude -p` sem argumento de prompt lê o stdin. `cwd` = raiz do workspace.
- Mapeamento de `Mode`: `plan`→`--permission-mode plan`; `edit`→`acceptEdits`; `auto`→`auto`.
- Saída JSON (C03/C10): objeto único com `result` (texto final), `is_error`, `subtype`, `terminal_reason`, `total_cost_usd`
  (custo de **lista da API**, não consumo do plano), `usage`, `modelUsage` (modelo efetivamente usado), `permission_denials`.
  Com `--json-schema`, a resposta estruturada vem em `structured_output` (C05).
- `stream-json` exige `--verbose` (C06); a linha final tem `type: "result"`.
- Auth ausente (C12): exit 1, `is_error: true`, `result: "Not logged in · Please run /login"`, `terminal_reason: "api_error"`.
  Classificar `auth` por esse texto/combinação, não só por exit code.
- **Hardening do Claude: NÃO comprovado.** `--settings` com `deny` (`Read(//C:/caminho)`) e `--restricted` (C11a/C11b) negaram a leitura,
  mas o controle sem nenhum hardening (E3) também foi negado: a negação vem do confinamento padrão ao cwd + `--permission-prompts none`.
  Teste pendente (M3/M6): `--add-dir` na pasta proibida + `deny`, para isolar o efeito do `deny`.
  Atenção: o cwd do workspace é a raiz, que contém as **duas** worktrees; a worktree da outra pista fica dentro do cwd e o confinamento
  não a protege. Logo o `deny` por caminho (sufixo oposto) é necessário.
- **IDs de modelo do Claude: usar IDs completos** (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`). O alias `haiku` resolveu para
  Sonnet em `plan` (C03–C08) e para Haiku em `acceptEdits`; o ID completo resolveu para Haiku nos dois modos (E1, E2).
  A causa do alias não foi investigada; a config não depende dele.
- Global do usuário afeta cada chamada: a configuração define `model: haiku` e um plugin de terceiros injeta contexto via hook `SessionStart`
  (~16–34 k tokens de cache por chamada). Avaliar `--safe-mode` / `--setting-sources` no M3.

### Antigravity
```
agy -p "<prompt>" --model "<id>" --mode <plan|accept-edits|auto> \
    --output-format json|stream-json [--json-schema <schema>] \
    [--print-timeout <s>] [--effort <nível>] [--agent <nome>]
    # --sandbox: NÃO usar como hardening (validado no M0: não bloqueia leitura)
```
- **Validado no M0 (agy 1.5.3):**
  - Prompt por **stdin: NÃO funciona.** `-p -` com prompt no stdin ignora o prompt (A04). **Usar argv.** O spawn é sem shell,
    então o limite é o do `CreateProcess` do Windows (~32 k caracteres), não o do `cmd.exe`. Validar o tamanho no código.
  - Modelos: `agy models` lista os IDs (ex.: `gemini-3.8-flash-low`, `gemini-4-argon-low`, `claude-sonnet-5-5-medium`). Os 3 testados foram aceitos.
  - Mapeamento de `Mode`: `plan`→`plan`; `edit`→`accept-edits`; `auto`→`auto`.
  - Saída JSON (`--output-format json`): objeto com `status` (`SUCCESS`/`ERROR`), `response` (**texto final, não `result`**),
    `conversation_id`, `duration_seconds`, `num_turns`, `usage` (tokens; **sem custo em USD**), `structured_output` + `json_schema` (quando há schema),
    `error` e `finished_reason` (em erro).
  - `--print-timeout 3s` (A08): **exit 3**; `status: ERROR`, `finished_reason: "print_timeout"`; stderr traz uma linha
    `AGY_ERROR: {"status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout",...}`. Usar o JSON de `AGY_ERROR` em `classifyError`.
  - `--output-format stream-json` (A06): linhas `{"event": ...}`; o evento final tem `event: "result"` com `response`.
  - `--mode accept-edits` (A09) gravou arquivo dentro da worktree. Worktree nova e cwd sem git: sem prompt de trust (A07, A03).
  - `--json-schema` com Flash (A05): `structured_output` obedecido, mas **inventou** `repos: ["frontend"]` num workspace sem repos.
    O código filtra sempre pelos repos configurados.
- **Cota esgotada:** formato **não observado** (não provocado no M0). `TODO(quota-real)`: capturar a mensagem real quando ocorrer.
  Até lá, classificar por `status: ERROR` + `AGY_ERROR` no stderr + texto com "quota"/"limit", com teste marcado como simulado.

### Execução de processo (`providers/process.ts`)
- `execa` (ou `child_process.spawn`) com `shell:false`; no Windows resolver shims `.cmd` (ex.: `claude.cmd`) explicitamente.
- Timeout duro → matar **árvore** de processos (`taskkill /T /F` no Windows, `process.kill(-pid)` no POSIX).
- Capturar stdout/stderr em arquivos (`raw/`), com limite de memória; env mínimo + herdado (nunca logar variáveis).
- Binário configurável (`bin`) para permitir CLIs falsas nos testes.

## 2. `config/defaults.json` (núcleo, genérico)

```jsonc
{
  "ladder": [
    { "tier": 1, "provider": "antigravity", "model": "gemini-3.8-flash", "effort": "low", "maxEffort": "high" },
    { "tier": 2, "provider": "claude",      "model": "claude-haiku-5-5", "maxEffort": null },
    { "tier": 3, "provider": "antigravity", "model": "gemini-4-argon", "effort": "medium", "maxEffort": "high" },
    { "tier": 4, "provider": "antigravity", "model": "claude-sonnet-5-5", "effort": "medium", "maxEffort": "high",
      "fallback": { "provider": "claude", "model": "claude-sonnet-5-5", "on": ["quota"] } },
    { "tier": 5, "provider": "claude",      "model": "claude-sonnet-5-5", "maxEffort": null },
    { "tier": 6, "provider": "claude",      "model": "claude-opus-5-5", "maxEffort": null }
  ],
  "classifier": { "provider": "antigravity", "model": "gemini-3.8-flash", "effort": "low", "timeoutMs": 90000 },
  "routing": {
    "defaultTier": 4,
    "floors": { "needsSchemaChange": 4, "crossRepo": 5 },
    "escalateAfterIteration": 3          // sobe 1 degrau dentro da MESMA ferramenta
  },
  "pipeline": { "maxIterations": 5 },
  "timeouts": { "plannerMs": 900000, "developerMs": 2400000, "reviewerMs": 900000, "testerMs": 1800000 },
  "quota": { "defaultCooldownMin": 60 },
  "retries": { "overloaded": 3, "timeout": 1, "badOutput": 1 }
}
```
IDs preenchidos no M0 (`agy models` para o Antigravity; IDs completos para o Claude).

### 2.1 Esforço como campo separado (decisão do M0)

O `agy models` lista **o mesmo modelo em variantes de esforço** (sufixo `-low`/`-medium`/`-high`). Modelamos esforço como campo próprio,
não como parte do ID. Variantes disponíveis (saída de `agy models`):

| Modelo base (`model`) | Variantes de `effort` disponíveis |
|-----------------------|-----------------------------------|
| `gemini-3.8-flash` | low, medium, high |
| `gemini-4-argon` | low, medium, high |
| `claude-sonnet-5-5` | low, medium, high |
| `claude-opus-5-5` | low, medium, high |
| `gpt-oss-120b` | medium (fora da escada) |

Pontos de partida: **Flash `low`** (classificador e tier 1), **Argon `medium`** (tier 3) e **Sonnet `medium`** (tier 4, agy).
`high` existe em todos os modelos da escada e é usado como **degrau de escalada antes de subir de tier**.

**Pendência (não testada no M0):** confirmar que `--model gemini-3.8-flash --effort low` produz o mesmo que o ID `gemini-3.8-flash-low`.
Até lá, a config guarda o ID completo da listagem (`model` + `effort` são combinados para o ID real na hora da chamada). Testar no M3.

Esquema da escada com esforço (substitui o formato acima, mesma ordem de tiers):

```jsonc
{ "tier": 1, "provider": "antigravity", "model": "gemini-3.8-flash", "effort": "low",    "maxEffort": "high" },
{ "tier": 2, "provider": "claude",      "model": "claude-haiku-5-5",                    "maxEffort": null },
{ "tier": 3, "provider": "antigravity", "model": "gemini-4-argon",    "effort": "medium", "maxEffort": "high" },
{ "tier": 4, "provider": "antigravity", "model": "claude-sonnet-5-5", "effort": "medium", "maxEffort": "high",
  "fallback": { "provider": "claude", "model": "claude-sonnet-5-5", "on": ["quota"] } },
{ "tier": 5, "provider": "claude",      "model": "claude-sonnet-5-5",                   "maxEffort": null },
{ "tier": 6, "provider": "claude",      "model": "claude-opus-5-5",                     "maxEffort": null }
```

**Ordem de escalada** (`escalateAfterIteration`, D13), dentro da mesma ferramenta: (1) sobe o `effort` até `maxEffort`
(ex.: Argon medium → high); (2) só depois sobe para o próximo tier da mesma ferramenta (1→3→4; 2→5→6).
Para o Claude, `maxEffort: null` nesta fase: o `--effort` do `claude` (low…max) não entra na escada até o M4.

**Revisão do M0 e o formato antigo:** o tier 4 deixou de usar `fallback` com `model: "sonnet"`; o fallback também usa ID completo.

### 2.2 Erros, cooldown e mensagens (M9)

```jsonc
"retries": { "overloaded": 3, "timeout": 1, "badOutput": 1, "backoffBaseMs": 1000, "backoffMaxMs": 60000, "maxAttemptsPerCall": 6 },
"errorPatterns": {                       // regex (sem diferenciar maiúsculas) por provider e tipo; o workspace ACRESCENTA
  "claude":      { "quota": [], "rate-limit": ["hit your limit", "..."], "overloaded": ["overloaded"], "auth": ["not logged in", "..."] },
  "antigravity": { "quota": ["RESOURCE_EXHAUSTED", "quota", "..."], "rate-limit": ["..."], "overloaded": ["..."], "auth": ["..."] }
},
"resetAtFormats": [ { "pattern": "resets?\\s*(?:at\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)\\b", "kind": "hora12" } ],  // iso|segundos|minutos|horas|hora12|hora24; o do workspace vale primeiro
"messages": { "auth": { "claude": "... {id}", "antigravity": "..." }, "cliMissing": { "claude": "... {bin} ... {erro}", "antigravity": "..." } }
```
**Fechar a pendência 5 sem código:** colar um trecho da mensagem real de cota do agy em `errorPatterns.antigravity.quota` do `orchestra.config.json` (e, se ela trouxer horário de reset, um formato em `resetAtFormats`).

## 3. `orchestra.config.json` (por workspace) — exemplo GenialClin

```jsonc
{
  "$schema": "./node_modules/generic-orchestrator/schema.json",
  "name": "genial-clin",
  "root": "D:/Git/genial-clin",
  "stateDir": ".orchestra",
  "agentCwd": ".",                          // onde ficam CLAUDE.md / AGENTS.md
  "bins": { "claude": "claude", "agy": "agy" },

  "repos": {
    "backend":  { "shared": "genial-saude",                 "worktrees": { "claude": "genial-saude-claude",                 "antigravity": "genial-saude-antigravity" } },
    "front":    { "shared": "genial-saude-front",           "worktrees": { "claude": "genial-saude-front-claude",           "antigravity": "genial-saude-front-antigravity" } },
    "paciente": { "shared": "genial-saude-paciente",        "worktrees": { "claude": "genial-saude-paciente-claude",        "antigravity": "genial-saude-paciente-antigravity" } },
    "worker":   { "shared": "genial-integracao-agendamento/GenialIntegracaoAgendamentos",
                  "worktrees": { "claude": "genial-integracao-agendamento-claude/GenialIntegracaoAgendamentos",
                                 "antigravity": "genial-integracao-agendamento-antigravity/GenialIntegracaoAgendamentos" } }
  },

  "access": {
    "sharedRequiresAuthorization": true,    // D7 (estrito); false = leitura livre, escrita ainda exige
    "forbidOppositeSuffix": true
  },

  "roles": {
    "planner":   { "claude": { "instruction": "Leia e siga integralmente CLAUDE.md (papel Planner) e claude-agents/PIPELINE_RULES.md." },
                   "antigravity": { "instruction": "Atue como Planner conforme AGENTS.md e .agents/AGENTS.md." } },
    "developer": { "claude": { "instruction": "Atue como Developer: leia claude-agents/prompts/context.md e claude-agents/prompts/developer.md e siga-os." },
                   "antigravity": { "instruction": "Atue como Developer: siga .agents/skills/pipeline-context e .agents/skills/pipeline-developer." } },
    "reviewer":  { "claude": { "instruction": "Atue como Reviewer: claude-agents/prompts/reviewer.md." },
                   "antigravity": { "instruction": ".agents/skills/pipeline-reviewer." } },
    "tester":    { "claude": { "instruction": "Atue como Tester: claude-agents/prompts/tester.md." },
                   "antigravity": { "instruction": ".agents/skills/pipeline-tester." } }
  },

  "testPathGlobs": ["**/*Test*/**", "**/*.spec.ts", "**/*.test.ts", "**/*Tests.cs"],
  "resources": { "migrations:backend": { "exclusive": true } },
  "schemaRepos": ["backend"],               // repos cujo needsSchemaChange exige lock de migrations

  "classifierContext": "Produto GenialClin: backend .NET 8/EF Core/DDD; frontends Angular 17 Material; worker de integração PostgreSQL. Migrations EF exigem lock."
}
```

Validação (zod + `src/config/semantic.ts`) rejeita: caminhos fora de `root`, worktrees repetidas, pista sem worktree para repo referenciado, `tier` duplicado (ou ausente) na escada, `maxEffort` menor que `effort`, `schemaRepos` desconhecido, chaves desconhecidas.
Regras de sufixo (D8, 01 §6): a worktree de cada pista precisa de um segmento com o sufixo da pista (`-claude` / `-antigravity`), não pode conter o sufixo oposto, e o checkout compartilhado não pode ter sufixo. `stateDir` precisa estar dentro de `root` e fora de qualquer repo gerenciado.

## 4. `task.json`

Estado real gravado desde o M7a (`src/core/state.ts`, interface `Tarefa`). Campos do pipeline são opcionais (tarefas do M5 não os têm).

```jsonc
{
  "id": "20261109-1032-ab12",
  "createdAt": "...", "updatedAt": "...",
  "description": "texto original do usuário",
  "status": "developing",              // queued|classifying|waiting_lane|waiting_lock|planning|developing|reviewing|testing|done|blocked|failed|cancelled|needs_user
  "motivo": null,                       // blocked/needs_user/failed: max_iterations, scope_violation, interrupted, quota, auth, bad_output...; done: dry_run
  "lane": "claude", "pid": 1234,        // pid do processo que executa (pid null + waiting_* = tarefa estacionada)
  "authorizations": ["backend"],       // --authorize: pastas sem sufixo liberadas SÓ nesta tarefa
  "forcedTier": null,
  "repos": ["backend"], "reposOrigem": "usuario", // --repos vence a classificação; "classificacao" ou "todos"
  "classification": { /* ResultadoClassificacao, também em classification.json */ },
  "route": { "tier": 4, "provider": "antigravity", "model": "claude-sonnet-5-5", "effort": "medium", "lane": "antigravity", "fallbackUsed": false },
  "iteration": 2, "stage": "developer",  // PRÓXIMA etapa a executar (é daqui que `resume` retoma)
  "lastStatus": { "review": "REJECTED", "test": null },
  "reviewValid": false,                 // a aprovação do Reviewer ainda vale (sem mudança de produção desde então)
  "locksNecessarios": ["migrations:backend"], // decididos pelo PLANO (seção impactoBd), não pela classificação
  "baseRelatorios": 1,                  // após fallback de cota: relatórios de iterações anteriores não entram nos handoffs
  "trabalhoIniciado": true,             // Developer/Tester já rodou: resume aceita worktree com alterações próprias
  "dryRun": false, "wait": false,
  "usage": { "calls": 7, "costUsd": 0 },
  "safetyPatches": ["<stateDir>/runs/<id>/safety/iter-01-reviewer-01"]
}
```

O histórico fica em `events.jsonl` (um evento por linha), não em `task.json`. Eventos do pipeline: `classified`, `routed`, `lane_acquired`, `waiting_lane`, `waiting_lock`,
`stage_started`, `role_started`, `role_finished`, `retry`, `reprompt`, `safety_patch_saved`, `scope_violation`, `plan_saved`, `plan_ready`, `developer_done`, `review_approved`,
`review_rejected`, `test_passed`, `test_failed`, `iteration_advanced`, `escalated`, `escalation_unavailable`, `fallback_applied`, `resumed`, `task_finished`, `dry_run_*`.

## 5. Classificador — JSON Schema da resposta

```json
{
  "type": "object",
  "required": ["tier", "repos", "needsSchemaChange", "crossRepo", "rationale"],
  "properties": {
    "tier": { "type": "integer", "minimum": 1, "maximum": 6 },
    "repos": { "type": "array", "items": { "type": "string" } },
    "needsSchemaChange": { "type": "boolean" },
    "crossRepo": { "type": "boolean" },
    "rationale": { "type": "string", "maxLength": 400 }
  },
  "additionalProperties": false
}
```
Prompt do classificador (resumo): descrição da tarefa + `classifierContext` + régua de complexidade (1 = ajuste trivial/1 arquivo … 6 = refatoração
arquitetural/risco alto). Rodar em `--mode plan`, **cwd neutro** (pasta vazia do `stateDir`), sem acesso a repos. Resposta inválida ⇒ 1 reprompt ⇒ `defaultTier`.
O código **sempre** reaplica pisos e limita `repos` aos existentes em `repos`.

## 6. Handoff (mensagem a cada papel)

Gerado por `core/handoff.ts`; gravado em `iter-NN/handoff-<role>.md` e enviado por stdin. Estrutura fixa (rótulos em PT-BR, iguais às regras do workspace):

```
# HANDOFF — <ROLE> (ITER n)
Tarefa: <id> — <descrição>
Instrução do papel: <roles.<role>.<provider>.instruction>
Ferramenta/pista: <claude|antigravity>
Pastas permitidas (absolutas):
  - <worktree do repo A da pista>
  - ...
Pastas compartilhadas (sem sufixo): <proibidas | liberadas: lista>
Autorizações: <nenhuma | repo → caminho: "autorizado pelo usuário na tarefa <id>">
Pastas proibidas: pasta(s) do sufixo oposto (não acessar, nem ler/listar/buscar)
Entradas:
  PLANO: <conteúdo ou "(anexo abaixo)">
  DEV REPORT (ITER n-1): ...
  REVIEW REPORT (ITER n-1): ...
  TEST REPORT (ITER n-1): ...
Saída exigida: <bloco de relatório do papel + linha de status exata>
Regras: nunca commit/push/reset/clean/restore; nunca `dotnet ef database update`; UTF-8 sem BOM.
```

## 7. Relatórios e parsers (`core/parsers.ts`)

Blocos esperados (idênticos nas duas ferramentas):

- `DEV REPORT (ITER n)` — campos: Alterados, Criados, Mudanças, Builds, Migrations, Snapshot EF Core, Findings tratados, Riscos/pendências.
- `REVIEW REPORT (ITER n)` + linha **`REVIEW STATUS: APPROVED|REJECTED`**.
- `TEST REPORT (ITER n)` + linha **`TEST STATUS: PASSED|FAILED`**.
- `PLAN` com 10 seções numeradas (seção 3 = arquivos a alterar; seção 4 = arquivos a criar; seção 5 = migrations; critérios de aceite). **Conferir a numeração real em `AGENTS.md` do workspace** — o parser deve ser configurável (`planSections` em config) e tolerante.

Regras do parser:
- Status: regex `^\s*(REVIEW|TEST) STATUS:\s*(APPROVED|REJECTED|PASSED|FAILED)\s*$` (multiline); **usar a última ocorrência**.
  Ausente ou ambígua ⇒ `bad-output` (reprompt 1x: "emita apenas o relatório com a linha de status exata").
- `REVIEW STATUS: APPROVED` com findings BLOCKER/MAJOR listados ⇒ tratar como inconsistência e reprompt.
- Extrair do `DEV REPORT` a lista de arquivos e a migration (para `summary.md` e locks).
- Nunca confiar só no texto do agente para escopo: conferir com `git` (scope guard).

## 8. CLI do orquestrador (superfície)

```
orchestra init [--workspace <dir>]                 # cria orchestra.config.json de exemplo
orchestra doctor [--list-models]                   # versões das CLIs, config válida, worktrees existem/limpas, git ok
orchestra probe                                    # M0: sondagem das CLIs, grava docs/probe-results/
orchestra classify "<descrição>"                   # só classifica (imprime JSON)
orchestra run "<descrição>" [--tier N] [--authorize repo,...] [--repos a,b] [--dry-run] [--wait]
                                                   # --dry-run: NENHUMA CLI (nem o classificador); usa --tier ou routing.defaultTier e grava os handoffs
orchestra queue add "<descrição>" [--tier N] [--authorize ..] [--repos ..] | list | start [--drain] [--interval ms] | stop | cancel <id>
                                                   # run --dry-run [--classify]: --classify faz a classificação real no dry-run
orchestra status [<id>] [--json]                   # pistas, fila, tarefas
orchestra logs <id> [--follow] [--raw]
orchestra lane status|release <claude|antigravity> # liberar pista manualmente
orchestra resume <id>                              # reexecuta a partir do estágio salvo (após needs_user/blocked)
```
Códigos de saída: 0 ok; 1 erro de uso/config; 2 tarefa `blocked`/`needs_user`; 3 falha interna.

## 9. Pós-M7b: limites, critérios estritos e solution

```jsonc
"pipeline": { "maxIterations": 5, "strictAcceptanceCriteria": true },   // PASSED com [ ] em aberto = inconsistência (reprompt; persistindo, needs_user: acceptance_criteria_open)
"limits":   { "maxPermissionDenialsPerIteration": 3 },                 // acima disso: needs_user: permission_denials, antes do próximo papel
"repos": { "backend": { "shared": "...", "worktrees": { }, "solution": "App.sln" } }  // opcional; relativa à worktree; habilita dotnet build/test na allow-list
```
Allow-list do Claude por papel (gerada com o caminho de cada worktree da tarefa; ver `01` §6): `git -C <worktree> status|diff|log` (todos) e `dotnet build|test <solution>` (developer e tester). `PowerShell` é negado a todos. O handoff da pista do Claude traz a seção "Comandos permitidos" com as formas exatas.

## 10. Pré-M7c: branch por pista, guarda cruzada e comandos recomendados

```jsonc
"laneBranches": { "claude": "tasks/claude", "antigravity": "tasks/antigravity" },  // opcional; conferida (só leitura) antes de ocupar a pista
"access": { "sharedRequiresAuthorization": true, "forbidOppositeSuffix": true, "crossLaneGuard": false }  // true: snapshots da OUTRA pista (se ociosa) antes/depois de cada chamada
```
Branch divergente na pista da tarefa: recusa (`waiting_lane`) com a lista repo/branch atual/esperada. Guarda cruzada: qualquer diferença na outra pista = `needs_user: scope_violation`; outra pista ocupada = guarda desligada com aviso. O handoff da pista do Antigravity traz "Comandos recomendados" (não impostos por permissão); a pista do Claude, "Comandos permitidos".

## 10. M10a: tetos impostos pelo código, quebra-loop e critérios verificáveis

```jsonc
"routing":  { "maxTierByLane": { "claude": 2, "antigravity": 1 } },        // teto de tier por pista; sem a chave = sem teto
"limits":   {
  "maxRepeatedFailure": 2,                                                // mesmo motivo de falha N vezes seguidas => needs_user: repeated_failure (0 desliga; 1 é inválido)
  "maxRealCallsPerRun": { "claude": 12, "antigravity": 12 }              // chamadas reais por run e por ferramenta; {} = sem teto
},
"pipeline": { "unverifiableCriteriaPatterns": ["\bBOM\b", "\bUTF-?8\b"] } // regex (sem diferenciar caixa); [] desliga. Padrões completos em config/defaults.json
```
Flags por run (valem junto com a config; vence o mais restritivo): `orchestra run|queue add --max-calls <n|ferramenta=n,...> --max-tier <n|pista=n,...>` (ex.: `--max-calls claude=8,antigravity=8 --max-tier claude=2,antigravity=1`). Ficam gravadas na tarefa (`limitesRun`).

Comandos e flags do M10b2: `orchestra status [--all]` (dry-runs escondidos por padrão); `orchestra prune [--dry-run-days N] [--patch-days N] [--apply]` (prévia por padrão; exit 1 para valor inválido; exit 2 se algum item não pôde ser apagado); `orchestra doctor --lane claude|antigravity`; `orchestra run|queue add --plan-diff warn|block|off`. Config nova: `pipeline.eolCheck` (boolean, padrão `true`) e a seção `retention` (`dryRunDays` 7, `safetyPatchDays` 30; inteiros >= 0). Allow-list do Claude: `git diff` e `git log` só em formas exatas e `deny` de `--output` (ver `01`).

`pipeline.planDiffCheck` (`"warn"` padrão | `"block"` | `"off"`): plano × diff por pista (ver `01`). `warn` registra o evento `plan_diff_mismatch` e leva a divergência ao handoff do Reviewer; `block` para a tarefa com `needs_user: plan_diff_mismatch`; `off` não compara. Exemplo: `"pipeline": { "planDiffCheck": "block" }`. Arquivos previstos = caminhos de arquivo/pasta das seções 3 e 4 do PLANO (primeiro caminho de cada item principal; sub-itens só se começarem por um caminho; identificadores e texto livre não contam).

Flag `--validation <build-only|full>` (`run` e `queue add`; padrão `full`; qualquer outro valor: exit 1 com mensagem de uso). Não há chave de config: o modo é por run, fica gravado na tarefa (`validacao`) e o `resume` o preserva. `build-only`: pista Claude = `dotnet test` negado ao Developer e ao Tester (allow-list e handoff coerentes) e Planner restrito a critérios verificáveis por `dotnet build`/`git`; pista Antigravity = recomendação no handoff (limitação registrada, pendência 23). `summary.md` traz a linha "Validação: build-only". O handoff do Tester ganhou a regra literal dos critérios (ver `01` §6/pipeline).

- **Teto de tier (`needs_user: tier_ceiling`)**: checado ANTES de cada chamada real (rota atual acima do teto da pista), na escalada (a rota escalada fica gravada, a tarefa para na hora) e no fallback de cota (teto da pista de destino). Escalar o esforço dentro do mesmo tier NÃO é mudança de tier e continua permitido. Substitui o uso temporário de `escalateAfterIteration`.
- **Teto de chamadas (`needs_user: call_cap`)**: contador por ferramenta em `task.json` (`chamadasReais`), incrementado e gravado ANTES de cada chamada (uma chamada interrompida também consome cota). Conta cada tentativa: Planner/Developer/Reviewer/Tester, reprompts de formato, retentativas e a chamada do classificador (esta conta, mas não é bloqueada). O evento `role_started` traz `chamada` e `teto`; `summary.md` mostra a contagem por ferramenta. O teto vale para o run inteiro: `resume` não zera a contagem.
- **Quebra-loop (`needs_user: repeated_failure`)**: após cada Tester `FAILED` / Reviewer `REJECTED`, extrai os itens reprovados (critérios `[ ]` e itens de "Falhas:" do TEST REPORT; findings do REVIEW REPORT sem o `arquivo:linha`), reduz cada item ao conjunto de palavras significativas do título (sem acento, caixa, aspas e palavras vazias) e compara com a falha anterior do mesmo papel: item igual se a sobreposição `|A∩B| / min(|A|,|B|)` for >= 0,6; falha igual se os dois conjuntos de itens são não vazios e cada item casa com algum do outro (simétrico). Sem itens extraíveis nunca é "igual". `PASSED`/`APPROVED` zera a contagem. Detalhes em `core/limites.ts`.
- **Critérios verificáveis (Planner)**: o handoff do Planner traz a seção "Critérios de aceite verificáveis" com os comandos do Tester da pista; o PLANO é validado estaticamente (seção de critérios x `unverifiableCriteriaPatterns`): casando, o Planner recebe um reprompt (1x); persistindo, `needs_user: unverifiable_criteria`. Nenhum comando novo é liberado ao Tester e não existe categoria "não verificável por ambiente".
