# 05 — Riscos, incógnitas e validações

## 1. Incógnitas (resolver no M0)

| # | Incógnita | Como validar | Plano B se não funcionar |
|---|-----------|--------------|--------------------------|
| U1 | Formato/exit code do `agy -p` quando a **cota esgota** | Fixture real (aguardar ocorrência) ou mensagem colada pelo usuário; até lá simulada | Detectar por regex em stderr/JSON e por "falha repetida + mensagem contendo quota/limit"; `defaultCooldownMin` |
| U2 | `agy -p` aceita prompt por **stdin**? | Probe com pipe e com `-p -` | Arquivo de prompt em pasta do orquestrador + instrução "leia <arquivo>" — exige permitir leitura de `.orchestra/runs/**` nas regras dos agentes (ajuste de doc no workspace) |
| U3 | `--output-format json` do `agy` é estável e traz texto final + erros? | Probe com sucesso/erro | `stream-json` e reconstrução do texto; ou texto puro + parsers |
| U4 | `--json-schema` com Gemini 3.8 Flash obedece o schema? | 20 chamadas de classificação | Pedir JSON no prompt + parse tolerante + reprompt; manter pisos no código |
| U5 | IDs exatos de `--model` (Flash, Argon, Sonnet 5.5 no agy) | Listagem/`--help`/docs | Config manual pelo usuário; `doctor` testa cada modelo com prompt trivial |
| U6 | Comportamento com `cwd` em **raiz sem repo git** (workspace) e em worktree nova (trust do agy) | Probe nos dois cwds | Executar com `cwd` na raiz (padrão); registrar worktrees em `trustedWorkspaces` na Fase 2 |
| U7 | Hardening de permissões: `claude --settings` deny e `agy --sandbox` realmente bloqueiam leitura/escrita fora da pista? | Teste ativo: pedir ao agente para ler/escrever pasta proibida | Confiar só em prompt + scope guard pós-fato (camadas 1 e 3 de `01` §6) e documentar o risco residual |
| U8 | `claude -p` com `--permission-mode acceptEdits` executa `dotnet`/`npm`/`git` sem pedir confirmação? | Probe com comando Bash inofensivo | `--allowedTools "Bash(dotnet:*) Bash(npm:*) Bash(git status:*) ..."` por papel |
| U9 | Eventos `stream-json` expõem caminhos de ferramentas (para varredura de pasta proibida)? | Inspecionar saída | Sem varredura; apoiar em U7 e scope guard |
| U10 | Limites do plano Pro (janela de 5h) e como a CLI sinaliza | Observação + mensagem real | Cooldown conservador configurável; `status` mostra aviso |
| U11 | Shims no Windows (`claude.cmd`, `agy.cmd`) e quoting de argumentos | Testar spawn sem shell | `shell:true` apenas se inevitável, com escape cuidadoso |
| U12 | Tempo típico por papel (calibrar timeouts) | Medir nas execuções supervisionadas | Timeouts largos + configuráveis |

## 2. Riscos de produto

| Risco | Mitigação |
|-------|-----------|
| Agente viola pasta proibida/compartilhada | Camadas 1–3 (prompt, permissões, scope guard); violação ⇒ `needs_user`, nunca auto-reparar |
| Classificador subestima/superestima complexidade | Pisos no código; `--tier` manual; escalada por iteração; revisar amostras (M4) |
| Estouro de cota silencioso | Cooldown, `status` com avisos, tarefas `blocked` em vez de loop de retry |
| Conflito de migrations/ModelSnapshot entre pistas | Lock `migrations:<repo>`; Reviewer já trata snapshot espúrio como BLOCKER |
| Pista suja (alterações pré-existentes do usuário) | D10: exigir worktree limpa ou liberação explícita |
| Saída de agente fora do formato | Parsers tolerantes + 1 reprompt + `needs_user` |
| Processo órfão após crash do orquestrador | Registro de pids em `task.json`; `doctor` detecta; recuperação marca `interrupted` |
| Segredos em logs (connection strings) | Redação básica em `util/redact.ts` (padrões `Password=`, `Server=`, tokens); não logar env |
| Regra "nada dentro dos repos" violada pelo próprio orquestrador | Teste automatizado: nenhum caminho de escrita sob `repos.*` (M10) |

## 3. Script de sondagem (especificação do M0)

`scripts/probe.mjs` — sem dependências externas, Node ≥ 20, seguro (não altera repos; usa pasta temporária para worktree de teste via `git worktree add` **somente** em repo descartável criado em tmp, não nos repos reais).

Saída: `docs/probe-results/<AAAA-MM-DD-HHmm>/` com `NN-<caso>.{cmd,stdout,stderr,exit,json}` e `RESUMO.md` (tabela caso → ok/falhou/observação).
Casos mínimos: C01 versões; C02 help; C03 trivial `plan` (agy, claude); C04 stdin vs argv; C05 json-schema classificador (agy/Flash); C06 stream-json;
C07 cwd raiz sem git; C08 cwd worktree nova; C09 timeout curto; C10 comando Bash inofensivo com `acceptEdits`/`accept-edits`; C11 hardening deny/sandbox; C12 modelos aceitos.
Cada caso tem timeout próprio e **pergunta antes** de gastar cota além de ~20 chamadas no total (flag `--yes` para pular).

## 4. Decisões em aberto (com padrão adotado se o usuário não responder)

| Pergunta | Padrão adotado |
|----------|----------------|
| Leitura de pastas sem sufixo exige autorização? | Sim (estrito), configurável |
| Tier padrão se o classificador falhar | 4 |
| Tarefa pode ser dividida automaticamente em subtarefas por repo? | Não (Fase 1: uma tarefa = um fluxo, ainda que cross-repo) |
| Mensagens/relatórios do orquestrador em PT-BR | Sim |
| Notificação ao terminar tarefa | Só no `status`/console (sem push) |
| Onde instalar o orquestrador | `npm link` a partir do repo `generic-orchestrator`; workspace aponta por `orchestra.config.json` |
