# 06 — Guia de uso

Guia prático do `orchestra` (Fase 1). Para o porquê das decisões, veja `01-arquitetura.md`; para os contratos,
`02-contratos-e-config.md`; para o que **não** é garantido, `07-seguranca.md`.

## 1. Instalação

Requisitos: Node.js >= 22.12, Git, e as CLIs `claude` e `agy` instaladas e **autenticadas** (o orquestrador não faz login).
O `claude` roda com o login do plano: o orquestrador remove `ANTHROPIC_API_KEY` do ambiente das chamadas.

```powershell
git clone <url-do-repositorio> generic-orchestrator
cd generic-orchestrator
npm ci
npm run build
npm link            # opcional; sem isso use: node bin/orchestra.js <comando>
```

## 2. Preparar o workspace

O **workspace** é a pasta que contém o `orchestra.config.json` (não precisa ser um repositório git). Para cada repositório
lógico existem três pastas: a **compartilhada** (sem sufixo, do usuário), a worktree da pista Claude (`<nome>-claude`) e
a da pista Antigravity (`<nome>-antigravity`). Crie as worktrees você mesmo (o orquestrador nunca cria nem remove) nas
branches fixas `tasks/claude` e `tasks/antigravity` (configuráveis em `laneBranches`).

```powershell
git -C C:\work\meu-projeto\app worktree add ..\app-claude -b tasks/claude
git -C C:\work\meu-projeto\app worktree add ..\app-antigravity -b tasks/antigravity
orchestra init --workspace C:\work\meu-projeto     # cria o orchestra.config.json de exemplo
```

Edite o config (modelo comentado em `examples/monorepo-dotnet-angular/orchestra.config.json`):

| Chave | Para quê |
|---|---|
| `root`, `stateDir`, `agentCwd`, `bins` | pasta do workspace, onde fica o estado (`.orchestra`), cwd das CLIs, nomes dos binários |
| `repos.<nome>` | `shared`, `worktrees.{claude,antigravity}` e, para .NET, `solution` (caminho relativo à worktree) |
| `access` | `forbidOppositeSuffix` e `sharedRequiresAuthorization` (pasta sem sufixo só com `--authorize <repo>`) |
| `routing.maxTierByLane` | teto de tier por pista (padrão Claude 2, Antigravity 1) |
| `limits` | `maxRealCallsPerRun`, `maxPermissionDenialsPerIteration`, `maxRepeatedFailure` |
| `pipeline` | `planDiffCheck` (`warn`/`block`/`off`), `eolCheck`, `strictAcceptanceCriteria` |
| `retention` | `dryRunDays` (7) e `safetyPatchDays` (30), usados pelo `prune` |
| `roles` | instrução por papel e por pista (o que cada agente lê) |
| `testPathGlobs`, `resources` | quais arquivos são de teste; locks de recurso (ex.: migrations) |

## 3. Conferir o ambiente: `doctor`

```powershell
orchestra doctor --workspace C:\work\meu-projeto                 # tudo
orchestra doctor --workspace C:\work\meu-projeto --lane claude   # só o binário e as worktrees da pista (não lê a oposta)
```

Somente leitura. Verifica o config, os binários, as worktrees (existência, branch, limpeza) e as pistas. Resolva os
erros antes de rodar qualquer tarefa.

## 4. Rodar uma tarefa: `run`

```powershell
orchestra run --workspace C:\work\meu-projeto --dry-run --tier 1 "Descrição da tarefa"
orchestra run --workspace C:\work\meu-projeto --tier 1 --repos app --max-calls 8 --max-tier claude=2,antigravity=1 "Descrição da tarefa"
```

Flags do `run` (as mesmas, exceto `--dry-run`/`--classify`/`--wait`, valem em `queue add`):

| Flag | Efeito |
|---|---|
| `--dry-run` | grava os handoffs de cada papel **sem chamar nenhuma CLI** (nem o classificador; usa `--tier` ou o padrão). `--classify` faz a classificação real (gasta cota). |
| `--tier <n>` | força o tier (1–6) e pula o classificador. |
| `--repos <a,b>` | repositórios lógicos envolvidos (vence a classificação). |
| `--authorize <repos>` | libera a pasta compartilhada (sem sufixo) dos repos nesta tarefa. Sem isso ela é proibida. |
| `--max-calls <n\|ferr=n,...>` | teto de chamadas reais neste run, por ferramenta (`8` ou `claude=8,antigravity=4`). Ao atingir: `needs_user: call_cap` antes da chamada que ultrapassaria. |
| `--max-tier <n\|pista=n,...>` | teto de tier neste run (vale junto com `routing.maxTierByLane`; vence o mais restritivo). Acima: `needs_user: tier_ceiling`. |
| `--validation build-only\|full` | `full` (padrão): o Tester pode rodar `build` e `test`. `build-only`: `dotnet test` sai da allow-list do Claude e dos handoffs; no Antigravity é só recomendação (veja limitação 23). |
| `--plan-diff warn\|block\|off` | conferência plano × diff neste run (sobrepõe `pipeline.planDiffCheck`): `warn` avisa, `block` para com `needs_user: plan_diff_mismatch`, `off` desliga. |
| `--wait` | espera a pista/lock ficar livre em vez de estacionar a tarefa. |

Mensagem final do run: `done`, ou `needs_user`/`blocked`/`failed` com o motivo e o que fazer. O resultado fica **na worktree
da pista, sem commit**; o `summary.md` do run resume modelos, chamadas, negações, avisos e diff.

## 5. Fila e as duas pistas: `queue`

```powershell
orchestra queue add --workspace C:\work\meu-projeto --tier 2 "Tarefa A"
orchestra queue add --workspace C:\work\meu-projeto --tier 1 "Tarefa B"
orchestra queue list  --workspace C:\work\meu-projeto
orchestra queue start --workspace C:\work\meu-projeto --drain     # despacha as duas pistas em paralelo; Ctrl+C encerra com segurança
orchestra queue cancel <id> --workspace C:\work\meu-projeto
orchestra queue stop  --workspace C:\work\meu-projeto
```

O scheduler escolhe a pista pelo tier, respeita locks de recurso (migrations exclusivas) e cooldown por cota.

## 6. Acompanhar e investigar

```powershell
orchestra status [--all] [<id>] [--json]     # pistas e tarefas; dry-runs escondidos (use --all)
orchestra logs <id> [--follow] [--raw]       # eventos da tarefa (runs/<id>/events.jsonl) e saídas brutas
orchestra lane status [claude|antigravity]   # estado da pista e limpeza das worktrees (sem pista: as duas)
```

Estado em disco: `<stateDir>/runs/<id>/` com `task.json`, `events.jsonl`, `summary.md`, `iter-NN/` (handoffs, relatórios,
`raw/`) e `safety/` (patch de segurança do que havia na worktree antes de cada estágio).

## 7. Recuperação

- **Interrupção** (queda do processo, Ctrl+C no meio de uma chamada): ao rodar `status`/`lane status`/`queue list`, tarefas
  órfãs viram `needs_user: interrupted`. Retome com `orchestra resume <id> [--wait]`: recomeça do estágio salvo, preserva
  `--validation`/`--plan-diff` e os tetos.
- **`needs_user`**: leia `detalhe` no `status`/`summary.md`; motivos comuns: `scope_violation`, `permission_denials`,
  `repeated_failure`, `call_cap`, `tier_ceiling`, `plan_diff_mismatch`, `max_iterations`, `quota`, `auth`.
- **Liberar uma pista presa**: `orchestra lane release <pista>` (só mexe no `lanes.json`; **não** altera a worktree: revise
  o que ela contém antes de reutilizá-la).
- **Locks órfãos** (processo morto ou TTL vencido) são recuperados automaticamente.
- **Desfazer o que um agente fez** é sempre manual: o orquestrador nunca restaura, apaga nem commita. O `safety/` guarda um
  patch e um manifesto com instruções de restauração.

## 8. Limpeza: `prune`

```powershell
orchestra prune --workspace C:\work\meu-projeto            # PRÉVIA (nada é apagado)
orchestra prune --workspace C:\work\meu-projeto --apply    # apaga de verdade
orchestra prune --dry-run-days 3 --patch-days 14 --apply   # sobrepõe a retenção do config
```

Só dentro de `<stateDir>/runs`: registros de dry-run mais velhos que `retention.dryRunDays` e patches de segurança de tarefas
terminais (`done`/`failed`/`cancelled`) mais velhos que `retention.safetyPatchDays`. Nunca toca tarefa não terminal,
tarefa que segura pista, link simbólico nem caminho que saia de `runs/`. O apagado é registrado em `<stateDir>/prune.log`.

## 9. Primeira tarefa, passo a passo

1. `orchestra doctor` sem erros (worktrees limpas, nas branches `tasks/*`, pistas livres).
2. Escolha uma tarefa **pequena e verificável** (por exemplo, comentários de documentação em **um** arquivo), com critério
   claro: "edite somente este arquivo; não altere comportamento; o build deve continuar passando".
3. `orchestra run --dry-run --tier 1 "..."` e abra `runs/<id>/iter-01/handoff-*.md`: confira pastas permitidas/proibidas e
   comandos permitidos.
4. Rode de verdade com tetos: `--max-calls 8 --max-tier claude=2,antigravity=1 --plan-diff block` (e `--validation build-only`
   se não quiser a suíte de testes).
5. Acompanhe: `orchestra logs <id> --follow` (ou `status`).
6. No `done`: revise o resultado **você mesmo** na worktree (`git diff`, build). Commitar é com você.
7. Para descartar: faça-o manualmente (ex.: `git restore -- <arquivo>`) e rode `orchestra lane release <pista>`.

Regras de ouro: uma pessoa/agente por worktree; não edite uma worktree enquanto a pista dela está ocupada; nunca use
pasta sem sufixo como alvo sem `--authorize`; revise tudo antes de commitar.
