# Generic Orchestrator — Documentação de implementação

Orquestrador genérico (TypeScript/Node) que coordena **Claude Code** (plano Pro) e **Antigravity** (`agy`),
roteando tarefas por complexidade numa escada de 6 modelos e conduzindo o pipeline
**Planner → Developer → Reviewer → Tester**. Independente de repositório; versionado no GitHub;
tudo que é específico de um projeto vive em arquivos de configuração do *workspace*.

> **Foco atual: FASE 1** (duas pistas fixas, uma por ferramenta). A Fase 2 (worktree por tarefa) está
> descrita em `04-fase-2-worktrees-por-tarefa.md` apenas para que a Fase 1 não tome decisões que a bloqueiem.

## Ordem de leitura (para a sessão que vai implementar)

| # | Arquivo | Conteúdo |
|---|---------|----------|
| 0 | `00-contexto-e-decisoes.md` | Contexto, escada de modelos, decisões já tomadas, fora de escopo |
| 1 | `01-arquitetura.md` | Módulos, interfaces, fluxo de uma tarefa, estado em disco, segurança |
| 2 | `02-contratos-e-config.md` | Schemas de config, task.json, handoff, relatórios, parsers, templates de CLI |
| 3 | `03-plano-fase-1.md` | **Marcos M0–M10 com critérios de aceite** (o roteiro de trabalho) |
| 4 | `04-fase-2-worktrees-por-tarefa.md` | Evolução planejada (não implementar agora) |
| 5 | `05-riscos-e-validacoes.md` | Incógnitas, como validar (script de sondagem) e planos B |
| 6 | `06-guia-de-uso.md` | Guia de uso: instalação, init, doctor, run/queue, pistas, flags, prune, recuperação, primeira tarefa |
| 7 | `07-seguranca.md` | Camadas de proteção, garantias e limitações conhecidas |
| 8 | `08-referencia-cli.md` | `--help` real de todos os comandos (GERADO por `scripts/gerar-referencia-cli.mjs`; um teste confere) |

## Regras para quem implementa

1. Comece **sempre** pelo marco **M0 (sondagem das CLIs)**. Várias premissas deste plano (formato de erro de quota do `agy`,
   stdin, saída JSON, nomes de modelo) **não foram verificadas**. Registre os resultados em `docs/probe-results/` e
   ajuste `02-contratos-e-config.md` onde a realidade divergir.
2. Dependências mínimas (ver M1). Sem frameworks pesados.
3. Identificadores de código em inglês; comentários e docs em português (PT-BR); UTF-8 sem BOM, LF.
4. Windows é o ambiente do usuário (caminhos `D:\...`, PowerShell). Tudo deve funcionar em Windows; evite `bash`-ismos.
5. Commits no repositório do orquestrador: só quando o usuário pedir. Sugestão: um commit por marco.
6. O orquestrador **nunca** faz `git commit/push/reset/clean` nos repositórios gerenciados (ver decisão D9).
7. Teste de ponta a ponta com **CLIs falsas** (`fake-agy`, `fake-claude`) — não gaste cota real em testes automatizados.

## Testes (rápidos, lentos e a medição de intermitência)

- `npm test`: suíte **rápida** (unitários e integração leve; ~27 arquivos, ~440 testes, poucos segundos). É a do dia a dia.
- `npm run test:slow`: só os testes **lentos** (integração com CLIs falsas, scheduler, pipelines de várias iterações;
  lista em `vitest.shared.ts`, ~4 min). `npm run test:all`: os dois juntos.
- A lista de lentos é verificada por `test/unit/test-split.test.ts` (item inexistente ou arquivo de teste fora das duas listas falha).
- Timeouts: o padrão do vitest continua valendo para os rápidos; arquivo que cria repositórios git ou processos declara o perfil
  (`git`, `lento`, `muitoLento`) em `test/helpers/timeouts.ts` (`usarTimeouts('git')`), em vez de subir o timeout global.
- Intermitência: `npm run flaky -- --runs 30 --workers 4 --max-minutes 15 --out resultado.jsonl [arquivos...]` roda os
  arquivos em loop sob carga artificial (CPU + disco, no máximo metade dos núcleos; a máquina é compartilhada) e grava um
  JSONL por execução. Rodadas de até 15 min; repita até somar o número de execuções desejado.

## Limpeza do estado (prune)

`orchestra prune` (prévia) e `orchestra prune --apply` limpam, SÓ dentro de `<stateDir>/runs`, os registros de dry-run e os patches de segurança antigos de tarefas terminais (política em `retention` do config; `--dry-run-days` e `--patch-days` sobrepõem). Nada de tarefa não terminal é apagado; o que foi apagado fica em `<stateDir>/prune.log`. `orchestra status --all` mostra os dry-runs, que ficam escondidos por padrão.
