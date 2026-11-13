# generic-orchestrator

Orquestrador determinístico (TypeScript/Node) que coordena **Claude Code** e **Antigravity** (`agy`) num pipeline
**Planner → Developer → Reviewer → Tester**, em **duas pistas** (uma por ferramenta), sem nunca commitar, publicar
ou desfazer nada nos seus repositórios. Genérico: tudo que é do projeto vive em um `orchestra.config.json` no workspace.

> Estado: **Fase 1** (duas pistas fixas, uma worktree por repositório e por pista). Pré-1.0, `private`/`UNLICENSED`.
> Leia antes a seção [Limitações conhecidas](docs/07-seguranca.md#limitações-conhecidas): o orquestrador **reduz** risco,
> não o elimina.

## O que ele faz

- Classifica a tarefa (tier 1–6), escolhe a pista e o modelo e conduz os quatro papéis com handoffs em arquivo.
- Cada pista trabalha numa **worktree própria** por repositório (sufixos `-claude` / `-antigravity`); as pastas sem sufixo
  nunca são lidas, listadas nem alteradas.
- Camadas de proteção: allow-list do Claude, scope guard pós-fato, guarda cruzada entre pistas, whitelist estática de git
  só de leitura e disjuntor de negações ([visão completa](docs/07-seguranca.md)).
- Tetos por execução (`--max-calls`, `--max-tier`), modos de validação (`--validation`) e conferência plano × diff (`--plan-diff`).
- Resultado fica **na worktree, não commitado**: você revisa e commita.

## Requisitos

- Node.js >= 22.12, Git, e as CLIs **já autenticadas**: `claude` (plano Pro, sem `ANTHROPIC_API_KEY`) e `agy`.
- Windows é o ambiente principal (também previsto para outros sistemas, mas validado em Windows).
- Para projetos .NET: `dotnet` no PATH (a allow-list libera só `dotnet build|test <solution>` e `git -C <worktree> status|diff|log`).

## Instalação

```powershell
git clone <url-do-repositorio> generic-orchestrator
cd generic-orchestrator
npm ci
npm run build
npm link          # opcional: disponibiliza o comando `orchestra`
orchestra --version
```

Sem `npm link`: `node bin/orchestra.js <comando>` ou `npm run dev -- <comando>`.

## Primeiros passos (resumo)

```powershell
orchestra init --workspace C:\work\meu-projeto      # gera orchestra.config.json de exemplo
# edite repos, worktrees e instruções dos papéis (veja examples/monorepo-dotnet-angular)
orchestra doctor --workspace C:\work\meu-projeto    # config, binários, worktrees, pistas (somente leitura)
orchestra run --workspace C:\work\meu-projeto --dry-run --tier 1 "descrição da tarefa"   # sem chamar CLIs
orchestra run --workspace C:\work\meu-projeto --tier 1 --max-calls 8 --max-tier claude=2,antigravity=1 "descrição da tarefa"
```

Guia completo, passo a passo da primeira tarefa e todas as flags: [`docs/06-guia-de-uso.md`](docs/06-guia-de-uso.md).

## Documentação

| Arquivo | Conteúdo |
|---|---|
| [`docs/06-guia-de-uso.md`](docs/06-guia-de-uso.md) | Instalação, `init`, `doctor`, `run`/`queue`, pistas, flags, `prune`, recuperação, primeira tarefa |
| [`docs/07-seguranca.md`](docs/07-seguranca.md) | Camadas de proteção, o que cada uma garante e **limitações conhecidas** |
| [`docs/01-arquitetura.md`](docs/01-arquitetura.md) | Módulos, fluxo de uma tarefa, estado em disco |
| [`docs/02-contratos-e-config.md`](docs/02-contratos-e-config.md) | Schemas de config, `task.json`, handoffs, parsers |
| [`docs/CHANGELOG-impl.md`](docs/CHANGELOG-impl.md) | Histórico de implementação, decisões e pendências |
| [`docs/README.md`](docs/README.md) | Índice, regras de quem implementa, testes |

## Desenvolvimento

```powershell
npm test            # suíte rápida (CLIs falsas, sem cota)
npm run test:slow   # suíte lenta (pipelines completos com CLIs falsas)
npm run typecheck ; npm run lint ; npm run build
```

Nenhum teste automatizado chama CLI real. Chamadas reais só em execuções de aceite supervisionadas, com tetos.
