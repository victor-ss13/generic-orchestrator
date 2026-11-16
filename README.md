# generic-orchestrator

## O que é

O **generic-orchestrator** (comando `orchestra`) coordena duas ferramentas de IA para programação, o **Claude Code** e o
**Antigravity (`agy`)**, chamando as duas pela linha de comando, sem interface. Para cada tarefa que você descreve em texto,
ele conduz um pipeline **Planner → Developer → Reviewer → Tester** e deixa o resultado numa cópia de trabalho (*worktree*)
do seu repositório. Há **duas pistas**, uma por ferramenta, que podem trabalhar ao mesmo tempo em tarefas diferentes.
O orquestrador **nunca faz commit, push, reset ou clean** nos seus repositórios: você revisa o resultado e decide.

> Estado: Fase 1, pré-1.0, repositório privado (`UNLICENSED`). Leia a seção [Segurança e limitações](#9-segurança-e-limitações)
> antes de usar em código que importa: o orquestrador **reduz** risco, não o elimina.

## Índice

1. [Requisitos](#1-requisitos)
2. [Instalação](#2-instalação)
3. [Preparar um workspace](#3-preparar-um-workspace)
4. [Primeira tarefa (passo a passo)](#4-primeira-tarefa-passo-a-passo)
5. [Flags do `run` e do `queue add`](#5-flags-do-run-e-do-queue-add)
6. [As duas pistas em paralelo (`queue`)](#6-as-duas-pistas-em-paralelo-queue)
7. [Se algo der errado](#7-se-algo-der-errado)
8. [Comandos](#8-comandos)
9. [Segurança e limitações](#9-segurança-e-limitações)
10. [Documentação e testes](#10-documentação-e-testes)

## 1. Requisitos

| Item | Detalhe |
|---|---|
| Node.js | **>= 22.12.0** (campo `engines` do `package.json`) |
| Git | para clonar e para criar as worktrees (o orquestrador usa só comandos de leitura) |
| Claude Code (`claude`) | CLI instalada e **já logada** (plano com login; o orquestrador remove `ANTHROPIC_API_KEY` do ambiente das chamadas) |
| Antigravity (`agy`) | CLI instalada e **já logada** |
| .NET SDK, Node/npm do projeto etc. | só se as tarefas pedirem build/testes desses projetos (a allow-list do Claude libera `dotnet build` e `dotnet test` de uma solution configurada) |

O orquestrador não faz login por você. Confira com `claude --version` e `agy --version` (o `orchestra doctor` também faz isso).

## 2. Instalação

```powershell
git clone <url-do-repositorio> generic-orchestrator
cd generic-orchestrator
npm ci
npm run build
node bin/orchestra.js --version        # deve imprimir 0.1.0
```

Como chamar o CLI:

| Forma | Comando |
|---|---|
| Direto, sem instalar | `node C:\caminho\generic-orchestrator\bin\orchestra.js <comando>` |
| Atalho global (`orchestra`) | dentro da pasta do projeto: `npm link` (usa o campo `bin` do `package.json`); desfaz com `npm unlink -g generic-orchestrator` |
| Em desenvolvimento (TypeScript, sem build) | `npm run dev -- <comando>` |

Nos exemplos abaixo escrevo `orchestra <comando>`; troque por `node ...\bin\orchestra.js <comando>` se não usar `npm link`.
Depois de alterar o código-fonte, rode `npm run build` de novo.

## 3. Preparar um workspace

O **workspace** é uma pasta qualquer (não precisa ser um repositório git) que contém o `orchestra.config.json` e, lado a
lado, os seus repositórios. Para cada repositório lógico existem **três pastas**:

```text
C:\work\meu-workspace\
├── orchestra.config.json        (criado pelo `orchestra init`)
├── .orchestra\                  (estado do orquestrador; criado na primeira execução)
├── backend\                     pasta SEM sufixo: o repositório principal, seu (o orquestrador não a toca)
├── backend-claude\              worktree da pista Claude        (branch tasks/claude)
└── backend-antigravity\         worktree da pista Antigravity   (branch tasks/antigravity)
```

As worktrees são **criadas por você** (o orquestrador nunca cria nem remove). Cada pista só trabalha na própria pasta com sufixo.

### 3.1 Criar as worktrees

Se o repositório ainda não está no workspace:

```powershell
mkdir C:\work\meu-workspace
cd C:\work\meu-workspace
git clone <url-do-seu-repositorio> backend
```

Depois, com o repositório `backend` com pelo menos um commit:

```powershell
cd C:\work\meu-workspace
git -C backend worktree add ..\backend-claude      -b tasks/claude
git -C backend worktree add ..\backend-antigravity -b tasks/antigravity
```

Isso cria as duas pastas, cada uma numa branch própria. Vários repositórios: repita para cada um (`front`, `worker`...).

### 3.2 Gerar e editar o config

```powershell
cd C:\work\meu-workspace
orchestra init
```

O `init` cria o `orchestra.config.json` com um repositório de exemplo chamado `app`. **Edite** o arquivo (veja um exemplo
completo em [`examples/monorepo-dotnet-angular`](examples/monorepo-dotnet-angular/orchestra.config.json)). No caso acima, troque
`app` por `backend`:

```json
"repos": {
  "backend": {
    "shared": "backend",
    "worktrees": { "claude": "backend-claude", "antigravity": "backend-antigravity" }
  }
}
```

Chaves importantes:

| Chave | Para que serve |
|---|---|
| `root` | pasta do workspace (preenchida pelo `init`) |
| `stateDir` | onde fica o estado (`.orchestra`): tarefas, eventos, handoffs, patches de segurança |
| `agentCwd` | pasta em que as CLIs são executadas (`.` = a raiz do workspace) |
| `bins` | nome ou caminho dos executáveis: `{ "claude": "claude", "agy": "agy" }` |
| `repos.<nome>.shared` | pasta sem sufixo do repositório (relativa à raiz) |
| `repos.<nome>.worktrees` | as duas worktrees: `claude` e `antigravity` |
| `repos.<nome>.solution` | (.NET) solution relativa à worktree; habilita `dotnet build/test` na allow-list |
| `laneBranches` | branch esperada de cada pista (`tasks/claude`, `tasks/antigravity`); se a worktree estiver em outra, a pista recusa a tarefa |
| `access.sharedRequiresAuthorization` | a pasta sem sufixo só vira alvo com `--authorize <repo>` |
| `access.forbidOppositeSuffix` | proíbe a pista de tocar a worktree da outra |
| `access.crossLaneGuard` | liga a guarda cruzada (compara a worktree da pista oposta antes e depois de cada chamada) |
| `routing.maxTierByLane` | teto de tier por pista, por exemplo `{ "claude": 2, "antigravity": 1 }` (sem isso, não há teto) |
| `limits.maxRealCallsPerRun` | teto de chamadas reais por run e por ferramenta (sem isso, não há teto) |
| `pipeline.planDiffCheck` | `warn` (padrão), `block` ou `off`: confere os arquivos do plano contra o que foi alterado |
| `roles` | instrução de cada papel e de cada pista (o que o agente deve ler primeiro, por exemplo `CLAUDE.md`) |
| `testPathGlobs` | quais arquivos contam como teste (o Tester só pode escrever neles) |
| `resources` | recursos que exigem exclusividade, por exemplo `"migrations:backend": { "exclusive": true }` |
| `classifierContext` | uma frase sobre o projeto, usada pelo classificador de tarefas |

### 3.3 Conferir com o `doctor`

```powershell
orchestra doctor
orchestra doctor --lane claude          # só a pista Claude (não lê a outra)
```

O `doctor` só **lê**: roda `claude --version` e `agy --version`, confere o config, a existência das pastas e se as worktrees
estão limpas. Não consome cota. Termina com código 0 sem erros e **2** se houver algum erro. Corrija tudo que for `✖`
antes de continuar; `!` são avisos.

## 4. Primeira tarefa (passo a passo)

Escolha uma tarefa **pequena e verificável** e diga explicitamente o escopo. Exemplo:

> Adicione um comentário de documentação acima da constante `A` em `src/a.ts`. Edite somente este arquivo. Não altere comportamento.

**1) Dry-run: veja o que seria enviado, sem chamar nenhuma CLI** (custo zero):

```powershell
cd C:\work\meu-workspace
orchestra run --dry-run --tier 2 --repos backend "Adicione um comentário de documentação acima da constante A em src/a.ts. Edite somente este arquivo. Não altere comportamento."
```

Ele grava os quatro *handoffs* (as instruções de cada papel) em `.orchestra\runs\<id>\iter-01\handoff-*.md` e imprime o caminho.
Abra `handoff-developer.md` e confira as pastas permitidas/proibidas e os comandos permitidos.

**2) Execução real, com tetos:**

```powershell
orchestra run --tier 1 --repos backend --validation build-only --plan-diff block --max-calls 8 --max-tier "claude=1,antigravity=2" "Adicione um comentário de documentação acima da constante A em src/a.ts. Edite somente este arquivo. Não altere comportamento."
```

`--tier 1` manda a tarefa para a **pista Claude** (Haiku); `--tier 2` iria para a pista Antigravity (Flash). Sem `--tier`, uma
chamada ao classificador decide (gasta cota).

**3) Acompanhar** (em outro terminal):

```powershell
orchestra status                         # pistas e tarefas recentes
orchestra lane status                    # pistas e se as worktrees estão limpas ou sujas
orchestra logs <id> --follow             # eventos da tarefa em tempo real
```

**4) Ler o resultado.** Ao terminar com `done`, a mensagem diz "As alterações estão na worktree da pista". Veja:

```powershell
Get-Content -Encoding utf8 .orchestra\runs\<id>\summary.md    # resumo: modelos, chamadas, avisos, diff
git -C backend-claude status
git -C backend-claude diff
```

**5) Decidir (você).** O orquestrador não commita. Se estiver bom:

```powershell
git -C backend-claude add -A
git -C backend-claude commit -m "docs: comentário em A"
```

e depois leve o commit para onde quiser (merge/cherry-pick na sua branch). Se não quiser, descarte:

```powershell
git -C backend-claude restore -- src/a.ts       # ou: git -C backend-claude restore .
```

A pista **já fica livre** quando a tarefa termina (`orchestra status` mostra "livre"), mas a **próxima tarefa só começa com
a worktree limpa**: commite ou descarte antes. `orchestra lane release` não limpa a worktree; veja [Se algo der errado](#7-se-algo-der-errado).

## 5. Flags do `run` e do `queue add`

Todas existem no CLI real (veja [`docs/08-referencia-cli.md`](docs/08-referencia-cli.md), gerado do `--help`). As marcadas
com † só existem no `run`.

| Flag | O que faz | Padrão | Quando usar |
|---|---|---|---|
| `--workspace <dir>` | pasta do workspace | diretório atual | rodar de fora da pasta |
| `--tier <n>` | força o tier (1–7) e pula o classificador | classificador decide | sempre que você já sabe a complexidade; economiza uma chamada |
| `--repos <a,b>` | repositórios lógicos da tarefa | os que o classificador indicar | tarefas em vários repos ou para fixar o repo |
| `--authorize <repos>` | libera a pasta **sem sufixo** desses repos nesta tarefa | nenhuma | só quando a pasta sem sufixo é de fato o alvo |
| `--validation build-only\|full` | `full`: o Tester pode rodar build e testes. `build-only`: só `dotnet build` (o `dotnet test` sai da allow-list do Claude; no `agy` é só recomendação) | `full` | `build-only` quando a suíte de testes é lenta, instável ou irrelevante |
| `--plan-diff warn\|block\|off` | confere os arquivos do plano × alterados: avisa, para a tarefa ou desliga | `pipeline.planDiffCheck` (`warn`) | `block` em tarefas de escopo estrito |
| `--max-calls <n>` ou `<ferr>=<n>,...` | teto de chamadas reais neste run (`8` ou `claude=8,antigravity=4`) | `limits.maxRealCallsPerRun` (sem teto) | **sempre** em execuções reais |
| `--max-tier <n>` ou `<pista>=<n>,...` | teto de tier neste run (`2` ou `claude=1,antigravity=2`) | `routing.maxTierByLane` (sem teto) | **sempre**: impede escalar para modelos maiores |
| `--dry-run` † | grava os handoffs sem chamar CLI nenhuma | desligado | antes da primeira execução real |
| `--classify` † | com `--dry-run`: faz a classificação real (gasta cota) | desligado | raramente |
| `--wait` † | espera a pista ou o lock em vez de estacionar a tarefa | desligado | quando a pista está ocupada |

> **PowerShell:** valores com vírgula precisam de **aspas** (`--max-tier "claude=1,antigravity=2"`, `--max-calls "claude=8,antigravity=4"`,
> `--repos "backend,front"`). Sem aspas, o PowerShell trata `a,b` como uma lista e o CLI recusa com `too many arguments`.
> No bash/cmd as aspas também funcionam.

Tiers (escada padrão): 1 = Claude/Haiku, 2 = Antigravity/Flash, 3 = Antigravity/Sonnet (com fallback para Claude),
4 = Antigravity/Hydrogen, 5 = Claude/Sonnet, 6 = Antigravity/Argon, 7 = Claude/Opus. Um teto de tier para a pista
(`routing.maxTierByLane` ou `--max-tier`) faz a tarefa **parar** em vez de subir de modelo.

## 6. As duas pistas em paralelo (`queue`)

Para rodar uma tarefa em cada pista ao mesmo tempo, coloque-as na fila e inicie o despachante:

```powershell
orchestra queue add --tier 1 --repos backend --validation full  --plan-diff block --max-calls 8 --max-tier "claude=1,antigravity=2" "Tarefa para a pista Claude"
orchestra queue add --tier 2 --repos backend --validation build-only --plan-diff block --max-calls 8 --max-tier "claude=1,antigravity=2" "Tarefa para a pista Antigravity"
orchestra queue list
orchestra queue start --drain            # despacha e termina sozinho quando a fila esvaziar (Ctrl+C encerra com segurança)
```

Em outro terminal: `orchestra status` e `orchestra logs <id> --follow`. Outros comandos: `queue stop` (pede ao despachante para
encerrar) e `queue cancel <id>` (cancela uma tarefa que não está rodando).

**Regras para as duas pistas:**

- **Uma tarefa por pista por vez.** Duas tarefas para a mesma pista esperam em fila.
- **Worktree limpa** nas duas pistas antes de começar (`orchestra lane status`).
- **Ninguém mexe** nas pastas com sufixo (`*-claude`, `*-antigravity`) durante a execução: nem você, nem outro agente, nem o editor
  salvando arquivos. O orquestrador não distingue quem escreveu.
- Em paralelo, a guarda cruzada fica desligada (a outra pista está ocupada); o `--plan-diff block` compensa dentro de cada pista.
- Tarefas de pistas diferentes devem tocar **arquivos diferentes**.

## 7. Se algo der errado

`orchestra status` mostra o estado e o motivo entre colchetes; o detalhe completo (o que aconteceu e o comando sugerido) está
em `.orchestra\runs\<id>\summary.md` e em `orchestra logs <id>`. Estados: `done` (terminou), `needs_user` (precisa de você),
`blocked` (parou por limite ou erro transitório), `failed` (erro), `waiting_lane`/`waiting_lock` (esperando pista ou recurso),
`cancelled`.

| Estado: motivo | O que significa | O que fazer |
|---|---|---|
| `needs_user: repeated_failure` | o Tester (ou Reviewer) falhou duas vezes seguidas pelo mesmo motivo; outra iteração repetiria a falha | leia o relatório do Tester; ajuste o critério/ambiente e `orchestra resume <id>` |
| `needs_user: tier_ceiling` | a tarefa pediu um tier acima do teto (`--max-tier` ou `routing.maxTierByLane`) | revise o resultado; se quiser o tier maior, aumente o teto e `orchestra resume <id>` |
| `needs_user: call_cap` | atingiu o teto de chamadas reais do run | revise; para continuar, aumente o teto ou abra novo run; `orchestra resume <id>` |
| `needs_user: plan_diff_mismatch` | com `--plan-diff block`: os arquivos alterados não batem com o plano | veja os arquivos citados na mensagem; revise/descarte e rode de novo, ou use `warn` |
| `needs_user: scope_violation` | algo foi alterado fora das pastas da tarefa, houve commit novo ou o Tester mexeu em arquivo de produção | **revise o que mudou** (`git status`/`diff` das worktrees); desfaça manualmente o indevido; o patch de segurança em `runs\<id>\safety\` guarda o estado anterior |
| `needs_user: permission_denials` | muitas negações de permissão do Claude numa iteração (o agente tentou comandos não liberados) | veja os comandos negados no `status`; ajuste a tarefa ou o handoff e `resume` |
| `needs_user: unverifiable_criteria` | o plano trouxe critérios de aceite que o Tester não consegue verificar (por exemplo "UTF-8 sem BOM") | reescreva a tarefa com critérios verificáveis (build, `git diff`, testes) |
| `needs_user: interrupted` | o processo caiu ou foi interrompido no meio | `orchestra resume <id>`; se a pista ficou presa, `orchestra lane release <pista>` e confira a worktree |
| `needs_user: migration_lock_conflict` | o Developer criou uma migration sem o lock previsto no plano, ou o lock está em uso | resolva o conflito e `resume` (migrations nunca são aplicadas pelo orquestrador) |
| `needs_user: auth` / `cli_missing` / `bad_output` / `safety_patch_failed` | CLI não logada, não encontrada, saída inválida, ou não foi possível salvar o patch de segurança | siga a mensagem (logar na CLI, corrigir `bins`) e `resume` |
| `blocked: quota` | cota esgotada; a pista entra em cooldown | espere o horário indicado e `orchestra resume <id>` |
| `blocked: max_iterations` | várias iterações sem aprovação | revise o resultado na worktree; reescreva a tarefa menor |
| `blocked: overloaded` / `timeout` / `max_attempts` | erro transitório persistiu depois das tentativas | tente mais tarde: `orchestra resume <id>` |
| `blocked: handoff_too_large` | o contexto montado passou do limite | divida a tarefa |
| `failed: bad_input` / `unknown_error` / `internal_error` | erro de entrada ou inesperado | veja `orchestra logs <id>`; corrija e rode de novo |
| `waiting_lane` | a pista está ocupada, em cooldown, fora da branch esperada **ou com a worktree suja** | commite/descarte as alterações da worktree (ou espere), depois `orchestra resume <id>`; ou use `--wait`; para desistir, `queue cancel <id>` |

**Comandos de recuperação:**

- `orchestra resume <id> [--wait]`: reexecuta a tarefa do estágio salvo (preserva `--validation`, `--plan-diff` e os tetos).
- `orchestra lane release <claude|antigravity>`: libera a pista no `lanes.json` (para pista presa por tarefa interrompida).
  **Não altera nem limpa a worktree**: revise o que ela contém antes de reutilizá-la.
- **Recuperação automática:** `status`, `lane status` e `queue list` marcam tarefas órfãs (processo morto) como `needs_user: interrupted`;
  locks de processos mortos expiram sozinhos.
- `orchestra prune` (prévia) e `orchestra prune --apply`: apagam, só dentro de `.orchestra\runs`, registros de dry-run com mais de
  7 dias e patches de segurança de tarefas encerradas com mais de 30 dias (`--dry-run-days` e `--patch-days` ajustam; padrões em
  `retention`). `orchestra status --all` mostra os dry-runs, que ficam escondidos por padrão.
- **Desfazer o que um agente fez é sempre manual** (`git restore`, `git diff` nas worktrees): o orquestrador nunca restaura nem apaga.

## 8. Comandos

| Comando | Para que serve |
|---|---|
| `orchestra init` | cria o `orchestra.config.json` de exemplo |
| `orchestra doctor [--lane <pista>]` | verifica config, binários, pastas e worktrees (só leitura) |
| `orchestra run <descricao>` | classifica, roteia e executa uma tarefa |
| `orchestra queue add\|list\|start\|stop\|cancel` | fila e despacho nas duas pistas |
| `orchestra status [--all] [--json] [id]` | pistas e tarefas recentes |
| `orchestra logs <id> [--follow] [--raw]` | eventos da tarefa e saídas brutas |
| `orchestra lane status [pista]` / `lane release <pista>` | estado das pistas e liberação |
| `orchestra resume <id> [--wait]` | retoma uma tarefa parada |
| `orchestra prune [--apply]` | limpeza do estado antigo |
| `orchestra classify <descricao>` | só classifica (**usa cota real**) |
| `orchestra probe` | sondagem das CLIs (**usa cota real**; é do desenvolvimento do projeto) |

A saída exata de `--help` de cada comando está em [`docs/08-referencia-cli.md`](docs/08-referencia-cli.md) (gerada do próprio CLI).

## 9. Segurança e limitações

O orquestrador usa várias camadas: isolamento por worktree, allow-list de comandos para o Claude, verificação posterior de
escopo, guarda cruzada entre pistas, git de leitura apenas e disjuntores (negações de permissão, falhas repetidas, tetos de
chamadas e de tier). Detalhes e limitações completas em [`docs/07-seguranca.md`](docs/07-seguranca.md). O que você precisa saber:

- **O Antigravity (`agy`) não tem allow-list de comandos.** Na pista dele, a lista de comandos do handoff e o modo
  `build-only` são só **recomendações**; a única barreira é a verificação posterior de escopo (que detecta, mas não desfaz).
  Mantenha-o em tarefas pequenas (tier 1) e revise o diff.
- **As pastas sem sufixo não são monitoradas.** Se alguém ou algo as editar durante uma execução, o orquestrador não percebe.
  Elas só são protegidas por instrução, por regras de negação do Claude e por uma varredura best-effort da saída.
- A guarda cruzada e a checagem de branch são **opt-in** no config (`access.crossLaneGuard`, `laneBranches`); o `init` já as liga.
- Com as duas pistas ocupadas, a guarda cruzada fica desligada (ver [seção 6](#6-as-duas-pistas-em-paralelo-queue)).
- No modo `--validation full`, o Tester não consegue comparar com uma linha de base: ao ver falhas em outros módulos, decide
  por inferência que não são da mudança.
- A qualidade do código gerado, principalmente por modelos pequenos, **não é verificada** pelo orquestrador: revise tudo.
- `.orchestra\` contém trechos do seu código (handoffs, saídas brutas, patches): não o versione nem publique.

## 10. Documentação e testes

| Documento | Conteúdo |
|---|---|
| [`docs/06-guia-de-uso.md`](docs/06-guia-de-uso.md) | guia detalhado, glossário e checklist |
| [`docs/07-seguranca.md`](docs/07-seguranca.md) | camadas de proteção, garantias e limitações |
| [`docs/08-referencia-cli.md`](docs/08-referencia-cli.md) | `--help` real de todos os comandos (gerado) |
| [`docs/01-arquitetura.md`](docs/01-arquitetura.md) | módulos, fluxo de uma tarefa, estado em disco |
| [`docs/02-contratos-e-config.md`](docs/02-contratos-e-config.md) | schema do config, `task.json`, handoffs, parsers |
| [`docs/CHANGELOG-impl.md`](docs/CHANGELOG-impl.md) | histórico de implementação, decisões e pendências |
| [`docs/README.md`](docs/README.md) | índice completo dos documentos de projeto |

Testes (nenhum chama CLI real; usam CLIs falsas):

```powershell
npm test               # suíte rápida (segundos)
npm run test:slow      # suíte lenta (pipelines completos com CLIs falsas, alguns minutos)
npm run test:all       # as duas
npm run typecheck ; npm run lint ; npm run build
```
