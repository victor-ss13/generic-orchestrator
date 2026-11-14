# 08 — Referência da CLI (gerada)

> Arquivo GERADO a partir do próprio CLI: não edite. Para atualizar: `npm run build && node scripts/gerar-referencia-cli.mjs`.
> Um teste (`test/unit/readme-comandos.test.ts`) falha se este arquivo ficar diferente do `--help` real.

## `orchestra --help`

```text
Usage: orchestra [options] [command]

Orquestrador determinístico de Claude Code e Antigravity (Fase 1)

Options:
  -v, --version                   mostra a versão
  -h, --help                      mostra esta ajuda

Commands:
  init [options]                  Cria um orchestra.config.json de exemplo no
                                  workspace
  doctor [options]                Verifica config, binários, worktrees e pistas
                                  (somente leitura)
  probe                           Sondagem das CLIs (gera docs/probe-results/)
  classify [options] <descricao>  Apenas classifica uma tarefa e imprime o JSON
                                  (usa o classificador real)
  run [options] <descricao>       Classifica, roteia e executa o pipeline de uma
                                  tarefa (Planner, Developer, Reviewer, Tester)
  queue                           Fila de tarefas e despacho em duas pistas
  status [options] [id]           Mostra pistas e tarefas recentes (recupera
                                  tarefas interrompidas)
  logs [options] <id>             Mostra os eventos de uma tarefa
  lane                            Estado e liberação das pistas
  resume [options] <id>           Reexecuta uma tarefa a partir do estágio salvo
                                  (após needs_user, blocked ou interrupção)
  prune [options]                 Limpa o estado do orquestrador: registros de
                                  dry-run e patches de segurança antigos (prévia
                                  por padrão)
  help [comando]                  mostra a ajuda de um comando
```

## `orchestra init --help`

```text
Usage: orchestra init [options]

Cria um orchestra.config.json de exemplo no workspace

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra doctor --help`

```text
Usage: orchestra doctor [options]

Verifica config, binários, worktrees e pistas (somente leitura)

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --lane <pista>     verifica só a pista pedida (claude ou antigravity): binário
                     e worktrees dela, sem ler a oposta
  --list-models      lista os modelos disponíveis nas CLIs (ainda não
                     implementado)
  -h, --help         mostra esta ajuda
```

## `orchestra probe --help`

```text
Usage: orchestra probe [options]

Sondagem das CLIs (gera docs/probe-results/)

Options:
  -h, --help  mostra esta ajuda
```

## `orchestra classify --help`

```text
Usage: orchestra classify [options] <descricao>

Apenas classifica uma tarefa e imprime o JSON (usa o classificador real)

Arguments:
  descricao          descrição da tarefa

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --tier <n>         força o tier (1 a 6), sem chamar o classificador
  -h, --help         mostra esta ajuda
```

## `orchestra run --help`

```text
Usage: orchestra run [options] <descricao>

Classifica, roteia e executa o pipeline de uma tarefa (Planner, Developer,
Reviewer, Tester)

Arguments:
  descricao                         descrição da tarefa

Options:
  --workspace <dir>                 pasta do workspace (padrão: diretório atual)
  --tier <n>                        força o tier (1–6), sem chamar o
                                    classificador
  --authorize <repos>               repos compartilhados liberados nesta tarefa,
                                    separados por vírgula
  --repos <repos>                   repos lógicos envolvidos (sobrescreve a
                                    classificação), separados por vírgula
  --dry-run                         grava os handoffs de cada papel sem chamar
                                    nenhuma CLI (nem o classificador; usa --tier
                                    ou o tier padrão)
  --classify                        com --dry-run: faz a classificação REAL (uma
                                    chamada ao classificador, gasta cota); sem
                                    --dry-run é ignorada
  --wait                            espera a pista (ou o lock) ficar livre em
                                    vez de estacionar a tarefa
  --max-calls <n|ferramenta=n,...>  teto de chamadas reais neste run (ex.: 8 ou
                                    claude=8,antigravity=4); ao atingir, para
                                    com needs_user: call_cap
  --max-tier <n|pista=n,...>        teto de tier neste run (ex.: 2 ou
                                    claude=2,antigravity=1); acima dele, para
                                    com needs_user: tier_ceiling
  --validation <modo>               modo de validação: build-only (nega dotnet
                                    test na pista Claude; só recomendação no
                                    agy) ou full (padrão)
  --plan-diff <modo>                plano × diff neste run: warn, block ou off
                                    (sobrepõe pipeline.planDiffCheck)
  -h, --help                        mostra esta ajuda
```

## `orchestra queue --help`

```text
Usage: orchestra queue [options] [command]

Fila de tarefas e despacho em duas pistas

Options:
  -h, --help                 mostra esta ajuda

Commands:
  add [options] <descricao>  adiciona uma tarefa à fila (o scheduler classifica
                             e despacha)
  list [options]             lista a fila (com o motivo da espera)
  start [options]            inicia o despacho (processo em primeiro plano;
                             Ctrl+C encerra com segurança)
  stop [options]             pede ao scheduler em execução que encerre com
                             segurança
  cancel [options] <id>      cancela uma tarefa que não está em execução
  help [comando]             mostra a ajuda de um comando
```

## `orchestra queue add --help`

```text
Usage: orchestra queue add [options] <descricao>

adiciona uma tarefa à fila (o scheduler classifica e despacha)

Arguments:
  descricao                         descrição da tarefa

Options:
  --workspace <dir>                 pasta do workspace (padrão: diretório atual)
  --tier <n>                        força o tier (1–6), sem chamar o
                                    classificador
  --authorize <repos>               repos compartilhados liberados nesta tarefa,
                                    separados por vírgula
  --repos <repos>                   repos lógicos envolvidos (sobrescreve a
                                    classificação), separados por vírgula
  --max-calls <n|ferramenta=n,...>  teto de chamadas reais desta tarefa (ex.: 8
                                    ou claude=8,antigravity=4)
  --max-tier <n|pista=n,...>        teto de tier desta tarefa (ex.: 2 ou
                                    claude=2,antigravity=1)
  --validation <modo>               modo de validação desta tarefa: build-only
                                    ou full (padrão)
  --plan-diff <modo>                plano × diff desta tarefa: warn, block ou
                                    off (sobrepõe pipeline.planDiffCheck)
  -h, --help                        mostra esta ajuda
```

## `orchestra queue list --help`

```text
Usage: orchestra queue list [options]

lista a fila (com o motivo da espera)

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra queue start --help`

```text
Usage: orchestra queue start [options]

inicia o despacho (processo em primeiro plano; Ctrl+C encerra com segurança)

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --drain            termina sozinho quando a fila esvaziar e nada estiver
                     rodando
  --interval <ms>    intervalo entre rodadas de despacho (padrão 1000)
  -h, --help         mostra esta ajuda
```

## `orchestra queue stop --help`

```text
Usage: orchestra queue stop [options]

pede ao scheduler em execução que encerre com segurança

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra queue cancel --help`

```text
Usage: orchestra queue cancel [options] <id>

cancela uma tarefa que não está em execução

Arguments:
  id                 id da tarefa

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra status --help`

```text
Usage: orchestra status [options] [id]

Mostra pistas e tarefas recentes (recupera tarefas interrompidas)

Arguments:
  id                 id de uma tarefa (opcional)

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --json             saída em JSON
  --all              inclui os registros de dry-run (ocultos por padrão)
  -h, --help         mostra esta ajuda
```

## `orchestra logs --help`

```text
Usage: orchestra logs [options] <id>

Mostra os eventos de uma tarefa

Arguments:
  id                 id da tarefa

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --follow           acompanha novos eventos até a tarefa terminar (Ctrl+C para
                     sair)
  --raw              mostra os arquivos de saída bruta registrados em
                     runs/<id>/iter-NN/raw/
  -h, --help         mostra esta ajuda
```

## `orchestra lane --help`

```text
Usage: orchestra lane [options] [command]

Estado e liberação das pistas

Options:
  -h, --help                 mostra esta ajuda

Commands:
  status [options] [pista]   Mostra o estado das pistas e a situação das
                             worktrees (somente leitura)
  release [options] <pista>  Libera a pista no lanes.json. Não altera a
                             worktree.
  help [comando]             mostra a ajuda de um comando
```

## `orchestra lane status --help`

```text
Usage: orchestra lane status [options] [pista]

Mostra o estado das pistas e a situação das worktrees (somente leitura)

Arguments:
  pista              claude ou antigravity (padrão: as duas)

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra lane release --help`

```text
Usage: orchestra lane release [options] <pista>

Libera a pista no lanes.json. Não altera a worktree.

Arguments:
  pista              claude ou antigravity

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  -h, --help         mostra esta ajuda
```

## `orchestra resume --help`

```text
Usage: orchestra resume [options] <id>

Reexecuta uma tarefa a partir do estágio salvo (após needs_user, blocked ou
interrupção)

Arguments:
  id                 id da tarefa

Options:
  --workspace <dir>  pasta do workspace (padrão: diretório atual)
  --wait             espera a pista (ou o lock) ficar livre em vez de estacionar
                     a tarefa
  -h, --help         mostra esta ajuda
```

## `orchestra prune --help`

```text
Usage: orchestra prune [options]

Limpa o estado do orquestrador: registros de dry-run e patches de segurança
antigos (prévia por padrão)

Options:
  --workspace <dir>   pasta do workspace (padrão: diretório atual)
  --dry-run-days <n>  idade mínima (dias) dos registros de dry-run a apagar
                      (padrão: retention.dryRunDays)
  --patch-days <n>    idade mínima (dias) dos patches de segurança a apagar
                      (padrão: retention.safetyPatchDays)
  --apply             apaga de verdade (sem esta flag só mostra a prévia)
  -h, --help          mostra esta ajuda
```
