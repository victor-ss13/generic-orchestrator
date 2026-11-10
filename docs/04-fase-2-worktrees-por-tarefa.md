# 04 — Fase 2: worktree por tarefa (evolução planejada)

> Não implementar agora. Serve para a Fase 1 não tomar decisões que a bloqueiem.

## 1. Objetivo

Permitir **várias tarefas por ferramenta ao mesmo tempo**, cada uma em sua própria worktree/branch descartável, mantendo o máximo de duas
*ferramentas* ativas (e agora N tarefas por ferramenta, limitado por cota e recursos).

## 2. Modelo

- Cada tarefa cria, para cada repo lógico envolvido: `git worktree add ../<repo>-<tool>--<taskId> -b task/<taskId> <base>`
  (ex.: `genial-saude-claude--20261109-ab12`).
- `<base>` = branch base configurada por repo (`baseBranch`), atualizada pelo usuário.
- Dependências por worktree: `npm ci` (front) / restore NuGet (cache global do NuGet já compartilha); opcional junction para `node_modules` com cuidado.
- Ao concluir/cancelar: `git worktree remove` (com o resultado preservado conforme política abaixo).
- A **pista fixa** da Fase 1 vira "vaga de execução": `maxConcurrent` por ferramenta (config), limitado também por cota.

## 3. Mudanças necessárias fora do orquestrador

- **Regras de pasta dos agentes** (CLAUDE.md, AGENTS.md, PIPELINE_RULES, prompts/skills): a whitelist deixa de ser pasta fixa e passa a ser padrão:
  `<repo>-claude` **e** `<repo>-claude--*` (Claude); `<repo>-antigravity` e `<repo>-antigravity--*` (Antigravity). Opostos continuam proibidos.
  Ideal: o handoff passa a trazer a lista **exata** de pastas da tarefa, e a regra diz "somente as pastas listadas no handoff".
- O `scope guard` passa a verificar por tarefa (cada tarefa tem diretórios próprios ⇒ **agora é possível atribuir** alterações por tarefa).
- Confirmar no M0/Fase 2 como `agy`/`claude` se comportam com `cwd` em worktree nova (trust de workspace do Antigravity).

## 4. Concorrência e conflitos

- **Locks**: `migrations:<repo>` continua (ModelSnapshot conflita entre tarefas), e passa a ser **por repo**, não por pista.
  Portas/bancos de teste: alocar faixa de portas por tarefa (`ports` na config) e banco de teste isolado ou lock.
- **Sobreposição de arquivos**: comparar arquivos previstos no plano (seções 3/4) entre tarefas ativas do mesmo repo; sobreposição ⇒ serializar ou alertar (config).
- **Prévia de merge**: `git merge-tree` entre branches de tarefas e a base. Como o orquestrador não commita (D9), usar *snapshot* sem poluir:
  índice temporário (`GIT_INDEX_FILE`), `git add -A`, `git write-tree`, `git commit-tree` (commit solto, sem branch) e `merge-tree --write-tree` — **[VALIDAR]**.
  Resultado vira alerta ("tarefa A e B conflitam em X"), nunca ação automática.
- Cota: o gargalo real. Scheduler considera `maxConcurrent` por ferramenta e cooldowns; prioridade por tier/ordem de chegada.

## 5. Política de commits (decisão pendente, recomendação: manter D9)

- Padrão: **sem commits do orquestrador**. A worktree da tarefa fica com mudanças não commitadas; o usuário revisa, commita na branch `task/<id>` e integra.
- Efeito colateral: `git worktree remove` recusa worktree suja ⇒ `orchestra task discard <id>` (confirmação explícita do usuário) usa `--force`.
- Opcional futuro (só com opt-in): commit por iteração **apenas** em `task/<id>`, nunca na base, nunca push, usuário faz squash. Habilitaria histórico por iteração e prévia de merge mais simples.

## 6. Transferência entre ferramentas (fallback de cota)

Com worktree por tarefa, o `--carry-patch` fica natural: gerar `git diff` na worktree origem e aplicar na worktree da ferramenta destino (código do orquestrador, não dos agentes).

## 7. Impactos de design a respeitar já na Fase 1

- Identificar worktrees por **`laneId` + `taskId`**, não só por ferramenta (campo `workdirs` em `task.json`, hoje preenchido com as worktrees fixas da pista).
- `scope-guard` e `handoff` recebem a lista de diretórios da tarefa por parâmetro (nunca derivam do nome da ferramenta dentro do código).
- `lanes.ts` isolado atrás de interface `ExecutionSlots` (Fase 1: 1 vaga por ferramenta; Fase 2: N).
- Locks já chaveados por recurso (`migrations:<repo>`), não por pista.

## Nota sobre nomes de branch (convenção do autor, registrada no M7b)

Na Fase 1 cada repositório tem uma branch fixa por pista: `tasks/claude` e `tasks/antigravity`. Na Fase 2 **não usar** `tasks/<ferramenta>/<id>`: como a branch `tasks/<ferramenta>` já existe, o Git não aceita criar uma referência "dentro" dela (conflito de diretório/arquivo em `refs/heads`). Usar `tasks/<ferramenta>--<id>`. O mesmo vale para a `task/<id>` citada acima, se vier a coexistir com uma branch `task`.
