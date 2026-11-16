# 00 — Contexto e decisões

## 1. Contexto

- Usuário: o autor (escolheu TypeScript/Node para o orquestrador — C# foi considerado e rejeitado).
- Recursos: **Claude Code** (plano Pro) e **Antigravity** (CLI `agy`, docs: https://antigravity.google/docs/cli/reference/).
- Projeto inicial de uso: um monorepo corporativo (o "projeto de referência"), workspace em `<workspace>` (a raiz **não** é repositório git).
  Sub-repositórios: `acme-api` (.NET 8 / EF Core / SQL Server, DDD), `acme-web` e `acme-portal`
  (Angular 17 + Material), `acme-worker/Acme.Worker` (worker .NET com PostgreSQL de terceiros).
- O pipeline de 4 agentes **já está unificado** entre Claude e Antigravity (Claude = referência), com os mesmos relatórios e
  as mesmas linhas de status. Arquivos de referência no workspace (a sessão implementadora deve lê-los se tiver acesso):
  `CLAUDE.md`, `CLAUDE_INSTRUCTIONS.md`, `claude-agents/PIPELINE_RULES.md`, `claude-agents/prompts/*.md`,
  `AGENTS.md`, `.agents/AGENTS.md`, `.agents/skills/pipeline-*/SKILL.md`.
- O orquestrador deve ser **genérico**: nada específico de um projeto no código; o projeto entra por `orchestra.config.json`.

## 2. Escada de modelos (7 níveis)

| Tier | Ferramenta | Modelo | Papel na escada |
|------|-----------|--------|-----------------|
| 1 | Claude Code | Haiku 5.5 | Simples |
| 2 | Antigravity | Gemini 3.8 Flash | Tarefas mais simples / triviais. **Também é o classificador.** |
| 3 | Antigravity | Claude Sonnet 5.5 | Moderada. **Fallback: Claude Code Sonnet 5.5** se a cota do Antigravity esgotar |
| 4 | Antigravity | Gemini 4 Hydrogen | Moderada a alta |
| 5 | Claude Code | Sonnet 5.5 | Alta |
| 6 | Antigravity | Gemini 4 Argon | Alta / complexa |
| 7 | Claude Code | Opus 5.5 | Mais complexa |

Os identificadores exatos de modelo para `--model` ficam em config (ver `02`) e são confirmados nas sondagens.

## 3. Decisões já tomadas

| ID | Decisão |
|----|---------|
| D1 | O orquestrador é **código determinístico**, não um agente LLM. O Gemini Flash apenas **classifica** (JSON por schema); o código valida, roteia, faz fallback e impõe segurança. |
| D2 | Provedores = **processos headless**: `agy -p ...` e `claude -p ...`. Nada de SDK/API paga. |
| D3 | Stack: TypeScript + Node.js ≥ 22.12, ESM. CLI própria `orchestra`. (Ajustado no M1: o `vitest` 5 exige Node ^22.12 ou ≥ 24; o piso original ≥ 20 era incompatível.) |
| D4 | **Núcleo global + workspaces registrados**: um repo do orquestrador; cada projeto tem `orchestra.config.json` (na raiz do workspace). |
| D5 | **Pista (lane) = ferramenta.** Fase 1 tem 2 pistas fixas: `claude` e `antigravity`. Cada pista opera **somente** nas worktrees do seu sufixo. Até 2 tarefas simultâneas (uma por pista). |
| D6 | O tier da tarefa decide a pista (tiers 2,3,4,6 → antigravity; 1,5,7 → claude). Pista ocupada → tarefa **espera na fila** (sem redirecionar automaticamente). Exceção: fallback de cota do tier 3. |
| D7 | Pastas **sem sufixo** (checkouts compartilhados) só com **autorização explícita do usuário na tarefa** (campo `Autorizações` do handoff). Interpretação estrita (até leitura exige autorização) — relaxável por config. |
| D8 | Pastas do sufixo oposto são proibidas. O orquestrador reforça por **hardening de permissões** (quando a CLI permitir) + **verificação pós-execução**. |
| D9 | **O orquestrador não commita.** A regra "agente nunca commita" permanece. Na Fase 1 as alterações ficam na árvore de trabalho da worktree da pista; o usuário revisa e commita. |
| D10 | A pista só aceita nova tarefa quando sua worktree estiver **limpa** (`git status --porcelain` vazio) ou o usuário liberar (`orchestra lane release`). |
| D11 | Loop do pipeline: máx. **5 iterações**; Reviewer reinicia após qualquer mudança de código de produção; sucesso = `REVIEW STATUS: APPROVED` + `TEST STATUS: PASSED`. |
| D12 | Prompts de handoff vão por **stdin** (ou argv se curto); cópia sempre gravada na pasta de estado. Não escrever arquivos dentro dos repositórios gerenciados. |
| D13 | Escalada de tier em caso de falhas repetidas fica **dentro da escada da mesma ferramenta** (ex.: 2→3→4→6; 1→5→7). Trocar de ferramenta no meio da tarefa = tarefa vai a `blocked` e o usuário decide (exceto fallback de cota do tier 3). |
| D14 | CLI de produção e testes com CLIs falsas desde o início (injeção do binário por config). |

## 4. Fora de escopo da Fase 1

- Worktree por tarefa e várias tarefas por pista (Fase 2).
- Commits automáticos, push, PR, merge.
- Interface gráfica / dashboard web (só CLI + arquivos de estado; um `status` legível basta).
- Execução de migrations de banco (continua proibido para agentes; ver regras do workspace).
- Roteamento por custo em dinheiro (só cota/limites de uso).

## 5. Glossário

- **Workspace**: pasta raiz com `orchestra.config.json` (ex.: `<workspace>`).
- **Repo lógico**: item de `repos` (ex.: `backend`, `front`), com checkout compartilhado + uma worktree por pista.
- **Pista (lane)**: canal de execução ligado a uma ferramenta; possui 1 worktree por repo lógico.
- **Tier**: posição na escada de modelos (1–7).
- **Papel (role)**: Planner, Developer, Reviewer, Tester.
- **Handoff**: mensagem estruturada que o orquestrador envia a um papel (tarefa, plano, relatórios anteriores, pastas, autorizações).
- **Run**: execução de uma tarefa; vive em `<stateDir>/runs/<taskId>/`.
