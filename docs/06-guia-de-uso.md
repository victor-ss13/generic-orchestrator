# 06 — Guia de uso

Guia detalhado do `orchestra`. O **README.md** da raiz é a porta de entrada (instalação, workspace, primeira tarefa, flags,
erros); este guia aprofunda e **não diverge dele**: todos os comandos e flags citados aqui existem no CLI real (a saída exata
do `--help` de cada comando está em [`08-referencia-cli.md`](08-referencia-cli.md), gerada do próprio CLI, e um teste confere).
Para o porquê das decisões, veja `01-arquitetura.md`; para os contratos, `02-contratos-e-config.md`; para o que **não** é
garantido, `07-seguranca.md`.

## 0. Glossário

| Termo | Significado |
|---|---|
| **Pista** (*lane*) | Uma das duas "linhas de trabalho": `claude` e `antigravity`. Cada pista usa uma ferramenta, uma worktree por repositório e executa **uma tarefa por vez**. As duas podem rodar em paralelo. |
| **Worktree** | Uma segunda pasta de trabalho do mesmo repositório git (`git worktree add`), numa branch própria. Aqui: `<repo>-claude` (branch `tasks/claude`) e `<repo>-antigravity` (branch `tasks/antigravity`). Criada por **você**. |
| **Pasta sem sufixo** (*shared*) | O checkout principal do repositório (`backend`). É seu: o orquestrador não a lê nem altera, a menos que você use `--authorize <repo>`. |
| **Workspace** | A pasta com o `orchestra.config.json` e, ao lado, os repositórios e suas worktrees. |
| **Tier** | Nível de complexidade de 1 a 6. Cada tier corresponde a uma ferramenta e a um modelo (escada em `config/defaults.json`); o tier decide a pista. |
| **Pipeline** | Os quatro papéis em sequência: **Planner** (faz o plano), **Developer** (altera o código), **Reviewer** (revisa, só leitura), **Tester** (valida e escreve só testes). Reprova → nova iteração, até `pipeline.maxIterations`. |
| **Handoff** | O arquivo de instruções montado para cada papel (`iter-NN/handoff-<papel>.md`): tarefa, pastas permitidas/proibidas, comandos permitidos, regras. É o que o agente recebe. |
| **Scope guard** | Verificação **posterior**: tira "fotografias" (HEAD e arquivos alterados, com hash) das worktrees antes e depois de cada chamada e acusa qualquer alteração fora do escopo. Só detecta; nunca desfaz. |
| **Guarda cruzada** | O scope guard aplicado à worktree da **pista oposta** (quem não deveria ter mudado nada). Só vale com a outra pista ociosa e com `access.crossLaneGuard: true`. |
| **Safety patch** | Cópia de segurança (patch git + manifesto) do que havia na worktree antes de estágios que escrevem; fica em `.orchestra/runs/<id>/safety/`. Serve para você restaurar à mão. |
| **Disjuntor** | Freio automático: muitas negações de permissão numa iteração, ou o mesmo erro duas vezes seguidas, ou o teto de chamadas/tier, param a tarefa em `needs_user`. |
| **Allow-list** | Lista de comandos que o Claude pode executar (só `git status`/`diff`/`log` em formas fixas e `dotnet build`/`test` da solution configurada). O Antigravity não tem equivalente. |
| **Dry-run** | Execução que só grava os handoffs, sem chamar nenhuma CLI. Custo zero. |

## 1. Visão do fluxo de uma tarefa

1. `orchestra run "<descrição>"` (ou `queue add`) cria a tarefa em `.orchestra/runs/<id>/`.
2. **Classificação** (a menos que `--tier` seja passado): uma chamada decide tier e repositórios.
3. **Roteamento**: o tier define pista e modelo; os tetos (`--max-tier`, `routing.maxTierByLane`) são verificados.
4. **Ocupação da pista**: exige worktree limpa, na branch esperada, sem cooldown e sem outra tarefa. Senão: `waiting_lane`.
5. **Planner → Developer → Reviewer → Tester**, cada um com seu handoff; depois de cada chamada o scope guard confere o escopo.
6. Reprovação volta ao Developer (nova iteração). Ao fim: `done` (alterações **na worktree, sem commit**) ou um estado de parada.
7. A pista é liberada. Você revisa, commita (ou descarta) e a próxima tarefa pode começar.

## 2. Workspace e config

Veja no README as seções 3.1 a 3.3 (criação das worktrees, `init`, tabela de chaves, `doctor`). Complementos:

- **`bins`** aceita caminho completo (`C:\\Users\\...\\claude.exe`). Em Windows, shims `.cmd` (instalação via npm) funcionam; argumentos com
  `" % ! ^ & | < >` não passam por shims `.cmd` (o prompt vai por stdin para evitar isso).
- **`repos.<nome>.solution`**: caminho da solution `.NET` relativo à worktree. Sem ele não há `dotnet build/test` na allow-list do repo.
- **`roles.<papel>.<pista>.instruction`**: texto que abre o handoff do papel naquela pista; é onde você diz ao agente que arquivos do
  projeto ler primeiro (por exemplo as regras do time).
- **`limits.maxPermissionDenialsPerIteration`** (padrão 3), **`limits.maxRepeatedFailure`** (padrão 2, 0 desliga) e
  **`pipeline.maxIterations`** (padrão 5) controlam os disjuntores.
- **`routing.maxTierByLane`** e **`limits.maxRealCallsPerRun`**: tetos permanentes; as flags `--max-tier`/`--max-calls` valem junto
  (vence o mais restritivo).
- **`retention`**: `dryRunDays` (7) e `safetyPatchDays` (30), usados pelo `prune`.
- O esquema completo e os padrões estão em `02-contratos-e-config.md` e `config/defaults.json`.

## 3. Rodar tarefas

### 3.1 `run` direto

Executa uma tarefa em primeiro plano. Códigos de saída: `0` concluída, `2` parada que pede ação (`needs_user`, `blocked`,
estacionada), `3` falha interna, `1` uso inválido (flag/valor errado).

```powershell
orchestra run --dry-run --tier 2 --repos backend "Descrição da tarefa"
orchestra run --tier 2 --repos backend --validation build-only --plan-diff block --max-calls 8 --max-tier "claude=2,antigravity=1" "Descrição da tarefa"
```

Em PowerShell, **valores com vírgula levam aspas** (`"claude=2,antigravity=1"`, `"backend,front"`); sem elas o PowerShell
separa em dois argumentos e o CLI responde `too many arguments`.

### 3.2 Fila e duas pistas

```powershell
orchestra queue add --tier 2 --repos backend --max-calls 8 --max-tier "claude=2,antigravity=1" "Tarefa A"
orchestra queue add --tier 1 --repos backend --validation build-only --max-calls 8 --max-tier "claude=2,antigravity=1" "Tarefa B"
orchestra queue list
orchestra queue start --drain            # termina quando a fila esvaziar
orchestra queue stop                     # (de outro terminal) pede ao despachante para encerrar
orchestra queue cancel <id>
```

O despachante escolhe a pista pelo tier, respeita locks de recurso (por exemplo migrations) e o cooldown por cota, e roda
no máximo **uma tarefa por pista**. `queue add` aceita `--tier`, `--repos`, `--authorize`, `--max-calls`, `--max-tier`,
`--validation`, `--plan-diff` (não tem `--dry-run`, `--classify` nem `--wait`).

### 3.3 Modos de validação

- `--validation full` (padrão): o Tester pode rodar `dotnet build` e `dotnet test` da solution. Falhas de testes em módulos que a
  mudança não toca **não** reprovam critérios do tipo "sem falha atribuível aos arquivos alterados" (regra literal do critério).
- `--validation build-only`: só `dotnet build`. Na pista Claude, `dotnet test` sai da allow-list e dos handoffs; na pista
  Antigravity é só orientação no handoff (não é imposta).
- `--plan-diff`: `warn` registra um aviso quando os arquivos alterados divergem dos previstos no plano; `block` para a tarefa
  (`plan_diff_mismatch`); `off` desliga.

## 4. Acompanhar e investigar

```powershell
orchestra status                          # pistas e tarefas recentes (dry-runs escondidos)
orchestra status --all                    # inclui os dry-runs
orchestra status <id>                     # uma tarefa
orchestra status --json                   # saída em JSON
orchestra lane status                     # as duas pistas e a limpeza das worktrees
orchestra lane status claude              # só uma pista
orchestra logs <id> [--follow] [--raw]    # eventos (e arquivos de saída bruta, com --raw)
Get-Content -Encoding utf8 .orchestra\runs\<id>\summary.md    # resumo da tarefa (UTF-8)
```

Estado em disco (`.orchestra/`): `lanes.json` (estado das pistas), `locks/`, `prune.log` e, por tarefa,
`runs/<id>/` com `task.json`, `events.jsonl`, `classification.json`, `summary.md`, `iter-NN/` (handoffs, relatórios
`dev-report.md`, `review-report.md`, `test-report.md` e `raw/` com as saídas brutas das CLIs) e `safety/` (patches).
`.orchestra` contém trechos do seu código: não o versione nem o publique.

## 5. Resultado, commit e descarte

O resultado de uma tarefa `done` está **na worktree da pista**, sem commit. O orquestrador não commita, não faz push nem
restaura nada. Faça você:

```powershell
git -C backend-claude diff                         # revisar
git -C backend-claude add -A
git -C backend-claude commit -m "mensagem"         # aceitar (depois integre onde quiser)
git -C backend-claude restore .                    # ...ou descartar alterações em arquivos rastreados
git -C backend-claude status --short                 # arquivos novos aparecem como "??": remova à mão o que não quiser
```

A pista já fica livre quando a tarefa termina, **mas a próxima tarefa exige worktree limpa** (D10). Se a worktree está suja, a nova
tarefa fica `waiting_lane` e a mensagem manda commitar/descartar; depois `orchestra resume <id>`. `orchestra lane release <pista>`
só corrige o `lanes.json` (pista presa por tarefa interrompida): **não limpa a worktree**.

## 6. Parada, erro e recuperação

A tabela de estados e motivos (`repeated_failure`, `tier_ceiling`, `call_cap`, `plan_diff_mismatch`, `scope_violation`,
`permission_denials`, `unverifiable_criteria`, `interrupted`, `quota`, `max_iterations`...) está no README, seção 7. Resumo do roteiro:

1. `orchestra status` → ver estado e motivo.
2. `orchestra logs <id>` e `summary.md` → ver o detalhe e o comando sugerido.
3. Revisar a worktree (`git status`, `git diff`); se houve `scope_violation`, desfazer **à mão** o que ficou fora do escopo
   (o patch em `runs/<id>/safety/` guarda o estado anterior).
4. Corrigir a causa (tarefa menor, teto maior, login da CLI, worktree limpa) e `orchestra resume <id>`.
5. Se a pista ficou presa: `orchestra lane release <pista>` e conferir a worktree com `orchestra lane status`.
6. Para desistir de uma tarefa parada: `orchestra queue cancel <id>`.

Recuperação automática: `status`, `lane status` e `queue list` marcam como `needs_user: interrupted` as tarefas cujo processo morreu;
locks de processos mortos expiram sozinhos.

## 7. Limpeza do estado: `prune`

```powershell
orchestra prune                                  # PRÉVIA: lista o que seria apagado
orchestra prune --apply                          # apaga de verdade
orchestra prune --dry-run-days 3 --patch-days 14 --apply
```

Só dentro de `.orchestra\runs`: registros de dry-run mais velhos que `retention.dryRunDays` e safety patches de tarefas
**encerradas** (`done`, `failed`, `cancelled`) mais velhos que `retention.safetyPatchDays`. Nunca toca tarefa não encerrada,
tarefa que segura pista, link simbólico nem caminho fora de `runs\`. O que foi apagado fica em `.orchestra\prune.log`
(exit 1 para valor inválido; exit 2 se algum item não pôde ser apagado).

## 8. Primeira tarefa: checklist

1. `orchestra doctor` sem `✖` (worktrees limpas, branches `tasks/*`, CLIs respondendo `--version`).
2. Tarefa pequena e verificável, com escopo explícito ("edite somente este arquivo; não altere comportamento; o build deve continuar passando").
3. `orchestra run --dry-run --tier 2 --repos <repo> "..."` e leitura de `runs/<id>/iter-01/handoff-*.md`.
4. Execução real **com tetos** (`--max-calls`, `--max-tier`) e `--plan-diff block`.
5. `orchestra logs <id> --follow` em outro terminal.
6. Revisão do diff na worktree **por você**; commit ou `restore`.

## 9. Regras de ouro

- Uma pessoa/agente por worktree. Não edite uma worktree com sufixo enquanto a pista dela estiver ocupada.
- Nunca use a pasta sem sufixo como alvo sem `--authorize <repo>`, e nem assim com outro agente trabalhando nela.
- Nenhuma execução real sem `--max-calls` e `--max-tier`.
- `classify` e `probe` gastam cota real; `doctor`, `status`, `logs`, `lane status`, `prune` (prévia) e `run --dry-run` não gastam.
- Revise tudo antes de commitar: o orquestrador não avalia a qualidade do código gerado.
