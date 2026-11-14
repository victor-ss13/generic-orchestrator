# 07 — Segurança: camadas, garantias e limitações

Revisão por leitura de código (M10c), sem chamadas reais. O objetivo do orquestrador é **reduzir** o que um agente
consegue fazer errado e **detectar** o que escapar; ele não é um sandbox. Tudo abaixo vale para a Fase 1 (duas pistas fixas).

## Modelo de ameaça

Os agentes (Claude Code e `agy`) são tratados como **não confiáveis**: podem seguir instruções erradas do conteúdo que leem,
errar escopo ou tentar comandos fora do combinado. O orquestrador, o config e o usuário são confiáveis. Fora de escopo:
código malicioso já presente no repositório, comprometimento das CLIs e do sistema operacional, e qualquer pessoa ou
agente que edite as worktrees **ao mesmo tempo** que uma pista (o orquestrador não consegue distinguir quem escreveu).

## Camadas

| # | Camada | Onde | O que faz | O que NÃO garante |
|---|---|---|---|---|
| 1 | **Isolamento por worktree** | `config` (`repos`, `access`), `core/lanes.ts`, handoff | Cada pista só recebe as pastas `-claude` ou `-antigravity`; o handoff lista pastas permitidas e proibidas; a pasta sem sufixo exige `--authorize`. Pista só ocupada com a worktree limpa e, se `laneBranches` estiver configurado (o `init` já configura), na branch esperada. | Não impede um agente de **tentar** ler outra pasta; é instrução + camadas 2 e 3. |
| 2 | **Allow/deny efetivo do Claude** | `providers/hardening.ts`, `core/comandos.ts` | `--settings` por chamada: `deny` de leitura/edição/escrita das pastas proibidas (formato `//c/caminho`); `allow` de Bash só em formas **exatas** com o caminho da worktree fixado: `git -C <wt> status:*`, `diff` e `log` em formas fixas, `dotnet build|test <solution>`; `deny` de `git diff|log --output…`; `PowerShell` negado a todos os papéis; Reviewer/Planner sem ferramentas de escrita. Modo `build-only` remove `dotnet test`. O handoff é gerado da **mesma lista** (nunca promete comando que a allow-list não cobre). | Casamento das regras é o da CLI do Claude (validado em produção para as formas do handoff). Forma fora da lista é negada. Edit/Write dentro das pastas permitidas não é restrito por arquivo (isso é a camada 3). |
| 3 | **Scope guard (pós-fato)** | `core/scope-guard.ts`, `core/safety-patch.ts` | Snapshot somente leitura (HEAD + `status --porcelain` + hash do conteúdo) antes e depois de cada chamada; detecta alteração fora das pastas da tarefa, commit novo, arquivo de produção alterado pelo Tester e varre a saída do agente por caminhos proibidos. Violação → `needs_user: scope_violation`. Salva patch de segurança antes de estágios que escrevem. | Só **detecta** (nunca desfaz). Não atribui autoria da alteração. |
| 4 | **Guarda cruzada entre pistas** (opt-in: `access.crossLaneGuard: true`, que o `init` já liga) | `core/pipeline.ts` (`cross_lane_guard*`) | Com a pista oposta ociosa, compara snapshots das pastas dela antes e depois de cada chamada. | **Desligada quando a outra pista está ocupada** (execução paralela): ver limitação 33. Nesse caso o plano × diff mitiga dentro de cada pista. |
| 5 | **Whitelist estática de git** | `git/git.ts` | Todo `git` do orquestrador passa por uma lista de vetores **exatos** (status, rev-parse, diff `--stat`/`--name-status`/`--binary HEAD`, ls-files, worktree list); qualquer `--out…` é recusado antes. Sem shell. Nunca commit, push, reset, clean, checkout, restore, stash ou `worktree add/remove`. | Vale para o **orquestrador**, não para o que o agente executa (isso é a camada 2 no Claude). |
| 6 | **Disjuntor e quebra-loop** | `core/pipeline.ts`, `core/limites.ts` | Negações de permissão acima de `limits.maxPermissionDenialsPerIteration` param a tarefa antes do próximo papel; falha repetida pelo mesmo motivo (`maxRepeatedFailure`) para o run; `--max-calls`/`--max-tier` e `maxRealCallsPerRun` limitam cota e escalada. | Não impede o dano de uma única ação permitida. |
| 7 | **Plano × diff** | `core/plano-diff.ts` | Compara os caminhos previstos no PLANO com os arquivos realmente alterados na pista: `warn` avisa, `block` para (`plan_diff_mismatch`). | Depende de o Planner listar os arquivos; não diz quem alterou. |
| 8 | **Locks e estado** | `core/locks.ts`, `core/lanes.ts` | Lock por pista e por recurso (migrations), com PID e TTL; recuperação automática de órfãos; `prune` só em `<stateDir>/runs`, revalidando caminho real e rejeitando link simbólico. | Locks são cooperativos entre processos do orquestrador. |

Outras salvaguardas (leitura de código):

- Processos são iniciados **sem shell** (`spawn` com argumentos separados; `windowsVerbatimArguments` só onde necessário) e com timeout duro que mata a árvore.
- O prompt vai por **stdin**, não por argumento; `ANTHROPIC_API_KEY` é removida do ambiente do Claude. O orquestrador não grava credenciais, mas as saídas brutas (`raw/`), handoffs e patches de segurança contêm trechos do código do projeto: trate `<stateDir>` como dado sensível (não o versione nem o publique).
- Caminhos que entram em regras `Bash(...)` rejeitam metacaracteres de shell (`"'`$&|;<>()*?!%^`).
- O orquestrador nunca executa `dotnet ef database update`; migrations só são **planejadas** (lock exclusivo) e a execução é do usuário.
- `npm audit --omit=dev`: 0 vulnerabilidades conhecidas na data desta revisão.

## Regra para a pasta sem sufixo

A pasta sem sufixo (`shared`) **não é monitorada** pelo orquestrador: nem snapshot, nem guarda cruzada, nem varredura. Ela só é
protegida por (a) instrução no handoff, (b) `deny` no `--settings` do Claude e (c) varredura best-effort da saída do agente. Se
outro agente ou pessoa a editar durante uma execução, **nada** no orquestrador detecta. Mantenha-a sem uso concorrente e
só a libere com `--authorize <repo>` quando for realmente o alvo.

## Limitações conhecidas

Números são os das pendências em `CHANGELOG-impl.md`.

| # | Limitação | Severidade | Mitigação / o que fazer |
|---|---|---|---|
| **23** | O `agy` **não tem allow-list nem hardening efetivo**: a lista de comandos do handoff e o modo `build-only` são só **recomendação**. O scope guard é a única barreira na pista Antigravity. | média | Mantenha o Antigravity nos tiers mais baixos (padrão: tier ≤ 1), worktree limpa e revise o diff. |
| **28** | A varredura de caminhos proibidos na saída do `agy` é **inconclusiva**: sem rastro de ferramentas, "0 referências" não prova que não houve leitura indevida. | média | Avaliar `--output-format stream-json` do `agy` para rastro de ferramentas. |
| **33** | **Guarda cruzada desligada** na execução paralela (as duas pistas ocupadas). O plano × diff mitiga dentro de cada pista, mas não diz **quem** escreveu. | baixa | Não edite worktrees durante a execução; use `--plan-diff block`. Possível evolução: guarda por pasta alvo. |
| **5** | **Padrão de erro de cota do `agy` é provisório** (a mensagem real nunca foi capturada); o cooldown automático por cota do Antigravity pode não disparar. | baixa | Configure `errorPatterns.antigravity.quota` (e `resetAtFormats`) quando a mensagem real aparecer. |
| **42** | A carga do teste de intermitência (`npm run flaky`) **não reproduz** a de um build completo de front-end; flakiness só visível com essa carga pode não aparecer. | baixa | Se a intermitência voltar, medir de novo com a carga real. |
| **45** | Detecção de EOL (`eol_mismatch`) é cega para linhas que o git considera inalteradas quando `core.autocrlf` está ligado; só avisa (não bloqueia); só arquivos rastreados e modificados. | baixa | Revise EOL no diff; `pipeline.eolCheck: false` desliga. |
| **46** | `prune` **não limpa** `safety/` de tarefas `blocked`/`needs_user` (podem ser retomadas); podem acumular. | baixa | Resolva a tarefa (`resume` ou `queue cancel`) e rode `prune --apply`. |
| **9** | Dependência de desenvolvimento: override de `minimatch` a rever quando o `@typescript-eslint` atualizar. Não afeta a execução. | baixa | Rever a cada atualização do lint. |
| — | **Pasta sem sufixo não monitorada** (acima). | média | Sem uso concorrente; `--authorize` só quando necessário. |
| — | Qualidade do conteúdo gerado (principalmente por modelos pequenos) **não é verificada** pelo orquestrador: o critério é build/teste e o parecer do Reviewer. | — | Revisão humana antes de commitar. |
| — | Modo `full`: o Tester infere "falha pré-existente" **sem linha de base** (não pode usar `stash`/`checkout`). Uma falha nova em outro módulo causada pela mudança poderia ser aceita. (pendência 47) | média | Para mudanças de comportamento, rode a suíte você mesmo antes e depois. |

## Checklist antes de usar num projeto novo

1. `orchestra doctor` limpo; worktrees criadas por você, nas branches `tasks/*`, sem alterações.
2. `retention`, `limits` e `routing.maxTierByLane` revisados; tetos por run sempre passados (`--max-calls`, `--max-tier`).
3. Nenhum humano ou agente editando as worktrees nem a pasta sem sufixo durante a execução.
4. Primeira tarefa em `--dry-run`, depois pequena, com `--plan-diff block`.
5. Resultado revisado por você; nada commitado pelo orquestrador.
