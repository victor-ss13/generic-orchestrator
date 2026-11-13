# 03 — Plano de implementação da Fase 1

**Meta da Fase 1:** dado um workspace configurado, `orchestra run "<tarefa>"` classifica, escolhe modelo/pista, executa o pipeline
Planner→Developer→Reviewer→Tester (≤5 iterações) com segurança de escopo, e deixa o resultado na worktree da pista;
`orchestra queue start` roda até **2 tarefas simultâneas (uma por pista)**.

Cada marco termina com: código + testes passando + nota curta em `docs/CHANGELOG-impl.md` (o que mudou / decisões / divergências do plano).

---

## M0 — Sondagem das CLIs (BLOQUEANTE)

Objetivo: transformar as incógnitas de `05-riscos-e-validacoes.md` em fatos.

Tarefas:
1. Script `scripts/probe.mjs` (depois promovido a `orchestra probe`) que, para `agy` e `claude`, executa e arquiva em `docs/probe-results/<data>/`:
   - `--version`, `--help` (e `-p --help`), listagem de modelos se existir.
   - Prompt trivial ("responda apenas OK") em modo `plan`: JSON de saída completo; exit code; tempo.
   - Prompt via **stdin** vs argv (agy e claude).
   - `--json-schema` com o schema do classificador (agy+Flash e, se aplicável, claude).
   - `--output-format stream-json` (formato dos eventos; existem eventos de tool-use com caminhos?).
   - Execução com `cwd` = raiz do workspace e `cwd` = uma worktree recém-criada (confiança/trust do agy; prompts interativos travam?).
   - Erro de **autenticação** e de **timeout** (`--print-timeout`) simulados.
   - **Cota esgotada do agy**: se não for possível provocar, pedir ao usuário que cole a mensagem real quando ocorrer; até lá usar fixture simulada e marcar `TODO(quota-real)`.
2. Verificar identificadores de modelo aceitos em `--model` para os 6 níveis; preencher `config/defaults.json`.
3. Testar hardening: `claude --settings` com regra `deny` sobre um caminho; `agy --sandbox` — o que realmente bloqueia?
4. Registrar tudo em `docs/probe-results/RESUMO.md` e **atualizar `02-contratos-e-config.md`** nos pontos [VALIDAR M0].

Aceite: `RESUMO.md` responde a cada linha da tabela de `05`; fixtures reais salvas em `test/fixtures/{claude,agy}/`.
Se algo crítico for impossível (ex.: `agy -p` sem JSON confiável), registrar o plano B escolhido antes de seguir.

## M1 — Esqueleto do projeto

- `package.json` (type: module, engines node ≥ 22.12 — exigido pelo `vitest` 5), `tsconfig` estrito, `vitest`, `eslint`+`prettier` (opcional), `tsx` para dev, build com `tsc`.
- Dependências sugeridas (mínimo): `zod`, `commander`, `execa`, `picocolors`, `proper-lockfile` (ou lock próprio), `tree-kill` (ou `taskkill`).
- Estrutura de pastas de `01-arquitetura.md`; `bin/orchestra.js`; `.gitignore` (node_modules, dist, .orchestra, docs/probe-results/**/raw se sensível).
- Scripts: `build`, `test`, `lint`, `dev`.

Aceite: `npm run build && npm test` verdes; `orchestra --help` lista os comandos (stubs).

## M2 — Config e validação

- `config/schema.ts` (zod) para `defaults.json` e `orchestra.config.json`; `load.ts` faz merge (workspace sobrescreve defaults) e resolve caminhos absolutos.
- Validações semânticas (ver `02` §3). Mensagens de erro claras em PT-BR.
- `orchestra init` gera config de exemplo; `examples/monorepo-dotnet-angular/orchestra.config.json` incluído.
- `orchestra doctor`: lê config, confere binários (`--version`), existência das worktrees, `git -C` ok, pistas limpas.

Aceite: testes unitários (config válida/inválida); `doctor` roda contra o workspace real e relata corretamente.

## M3 — Camada de processo e providers

- `providers/process.ts` (spawn, stdin, timeout, kill de árvore, arquivamento de raw).
- `providers/claude.ts` e `providers/agy.ts`: montagem de flags, mapeamento de `Mode`, parse da saída JSON, `classifyError` (usa fixtures do M0).
- `test/fake-cli/fake-agy.mjs` e `fake-claude.mjs`: scripts roteirizáveis por variável de ambiente/arquivo de roteiro
  (respostas por papel, saída de erro de cota, atraso para testar timeout, escrita de arquivo para simular edição).

Aceite: testes de integração dos providers contra as CLIs falsas cobrindo sucesso, timeout (árvore morta), cota, auth, saída malformada.
- **(M3, aceite, decisão do M0)** Toda chamada do orquestrador passa `--model` **explícito** (IDs completos no Claude; ID da listagem no `agy`)
  e **isola a configuração do usuário**: usar `--safe-mode` ou `--setting-sources` (escolher conforme teste no M3: o que desliga o plugin
  plugins de terceiros e o `model: haiku` global sem quebrar a autenticação do plano Pro). Teste de aceite: a chamada não depende de `model`/plugins globais
  e a autenticação continua funcionando.
Um teste de fumaça **opcional** (`npm run smoke`) contra as CLIs reais, desligado por padrão.

## M4 — Classificador e roteador

- `core/classifier.ts` (prompt, schema, validação, 1 reprompt, fallback `defaultTier`), pisos, `--tier` forçado.
- `core/router.ts`: tier → provider/model/pista; resolve fallback de cota do tier 4.
- `orchestra classify "<texto>"` (usa Flash real quando disponível; fake em testes).

Aceite: testes de tabela (entrada de classificação → tier final com pisos); resposta inválida → default; repos desconhecidos são descartados.
Conjunto de **10 tarefas de exemplo** (`test/fixtures/classifier-samples.json`) rodado manualmente contra o Flash real; ajustar prompt/régua e documentar acertos.

## M5 — Estado, eventos e pistas

- `core/state.ts` (escrita atômica, `events.jsonl`, recuperação), `core/lanes.ts` (`lanes.json`, busy/idle/cooldown, checagem de worktree limpa),
  `core/locks.ts` (lock com pid+ttl, detecção de lock órfão).
- `orchestra status`, `orchestra lane status|release`, `orchestra logs`.

Aceite: testes de concorrência de lock (2 processos), recuperação após crash simulado (tarefa vira `needs_user: interrupted`, pista liberável).

## M6 — Handoff, parsers e scope guard

- `core/handoff.ts` (template de `02` §6), `core/parsers.ts` (status, blocos, plano, tolerância a markdown/ruído), `core/scope-guard.ts`
  (snapshots antes/depois, regras de `01` §6, varredura de eventos `stream-json` por caminhos proibidos se disponível).
- `git/git.ts`: wrapper `git -C <dir>` apenas com comandos de leitura permitidos (lista branca estática; tentativa de outro subcomando lança erro).
- Geração do `--settings` de hardening para o Claude por run (se M0 confirmar suporte).

Aceite: testes com repositórios git temporários: edição fora da worktree → violação; commit feito pelo agente → violação; Reviewer que edita → violação;
Tester que edita produção → violação; sem violação → ok. Parser: casos com status duplicado, ausente, lowercase, dentro de bloco de código.

## M7 — Pipeline engine

> **Dividido:** M7a = motor + CLIs falsas (concluído; ver CHANGELOG). M7b = primeira execução real supervisionada (abaixo, "Execução real"), com teto de chamadas e autorização.

- `core/pipeline.ts`: máquina de estados de `01` §4; reprompts de `bad-output`; reinício no Reviewer após mudança de produção
  (detectar via diff entre snapshots do estágio Developer/Tester); `maxIterations`; escalada de tier na mesma ferramenta (`escalateAfterIteration`).
- Persistir após **cada** transição; `orchestra resume <id>` retoma do estágio salvo.
- `summary.md` final (relatórios, `git diff --stat` por repo, migrations, pendências, uso).
- `orchestra run` (síncrono, 1 tarefa): classifica → roteia → espera pista → pipeline → resumo.

Aceite: testes end-to-end com CLIs falsas: (a) aprovado de primeira; (b) Reviewer rejeita 2x e depois aprova; (c) Tester falha por produção → volta ao Developer → reinicia no Reviewer;
(d) estoura 5 iterações → `blocked`; (e) violação de escopo → `needs_user`; (f) cota no tier 4 → fallback para Claude Sonnet com plano reaproveitado; (g) `--authorize` libera pasta compartilhada no handoff.
Execução real supervisionada com uma tarefa trivial (tier 1 ou 2) no workspace de exemplo, **sem tocar pastas sem sufixo**.

## M8 — Fila e duas pistas simultâneas

- `core/scheduler.ts`: `queue add/list/start/stop/cancel`; loop que despacha ≤1 tarefa por pista, em paralelo; respeita cooldown, locks e worktree limpa;
  encerramento limpo (SIGINT → marca em andamento como `needs_user: interrupted` e mata filhos).
- Locks de recurso (`migrations:<repo>`); status `waiting_lane`/`waiting_lock` com motivo visível no `status`.
- Aviso de sobreposição (advisory): comparar arquivos das seções 3/4 dos planos de tarefas ativas em pistas diferentes; só alerta, não bloqueia.

Aceite: teste com 2 tarefas fake em pistas diferentes rodando em paralelo (tempo total ≈ máximo, não soma); duas tarefas na mesma pista serializadas;
duas tarefas com `needsSchemaChange` no mesmo repo serializadas pelo lock; Ctrl+C deixa estado consistente.

## M9 — Robustez de cota e erros

- Cooldown por `quota`/`rate-limit` com `resetAt` quando parseável; retries/backoff; mensagens ao usuário no `status`.
- Fallback do tier 4 completo (reenfileirar na pista claude, evento `fallback_applied`, registrar no `summary.md`).
- Tratamento de `auth` e `cli-missing` com instruções.

Aceite: testes com CLIs falsas simulando cota no meio do pipeline e cooldown expirando.

## M10 — Acabamento e opcionais

> **M10a (bloco A, offline)** feito: quebra-loop por motivo repetido, teto de tier, teto de chamadas reais e regra dos critérios verificáveis no Planner (ver `02` §10 e CHANGELOG). O restante (pendências 26, 29, 13, 25, 30, 10, 23, 28, 5) fica para o M10b.
>
> **M10a-2 (bloco A, offline)** feito: `--validation build-only` imposto por código na pista Claude (pendências 34 e 36), regra literal de critérios no Tester (37) e correção do falso positivo de migration "Migration necessária? Não." (35). Ver CHANGELOG-impl.md.

- README raiz (instalação, `init`, exemplo de uso), `docs/guia-de-uso.md` (operacional, curto).
- Opcional: `--carry-patch` no fallback (ver `01` §8); `roleTierDelta` por papel; relaxar `sharedRequiresAuthorization` para leitura;
  `orchestra logs --follow` colorido.
- Revisão final de segurança: auditar todas as chamadas `git` (lista branca), verificar que nada é escrito dentro dos repos gerenciados pelo orquestrador.

Aceite: **Definição de pronto** abaixo.

---

## Definição de pronto da Fase 1

1. `npm run build`, `npm test`, `npm run lint` verdes em Windows.
2. M0 documentado; nenhum ponto [VALIDAR M0] restante em `02` sem resposta.
3. Execução real supervisionada de pelo menos **uma tarefa por ferramenta** (uma na pista claude, uma na antigravity) e **uma execução com as duas pistas em paralelo**,
   com `summary.md` coerente e sem violações de escopo.
4. Nenhum commit/push/reset/clean emitido pelo orquestrador (auditável: lista branca de `git`).
5. Config de exemplo do monorepo .NET + Angular validada por `doctor`.
6. Lista de pendências/divergências registrada em `docs/CHANGELOG-impl.md`.

## Estratégia de testes

- Unitários: config, parsers, roteador/pisos, handoff, lista branca de git.
- Integração: providers × CLIs falsas; scope guard × repos git temporários (`git init` em tmp).
- E2E: pipeline completo com CLIs falsas roteirizadas.
- Real (manual, opt-in): `npm run smoke` e tarefas supervisionadas; nunca em CI.

> **M10b1 (confiabilidade, offline)**: B1-1 (testes intermitentes: pendências 30, 12, 11) e B1-2 (parser de arquivos previstos, pendência 39, e plano × diff por pista, pendência 18, decisão A-5 opção 1). Ver CHANGELOG-impl.md.

> **M10b2 (bloco A, offline)**: dry-run sem resumo inexistente (26), dry-run marcado/escondido e `prune` (29, 10), `doctor --lane` e `lane status` (13, 14), laço duplicado do `status` e caixa original dos caminhos (15, 43), regra `--output` (25), política de EOL (24) e `--plan-diff` por run. O bloco B (execução de aceite real) está ADIADO até as pistas voltarem a ficar limpas. Ver CHANGELOG-impl.md.

## Ordem e paralelismo sugerido

M0 → M1 → M2 → M3 → (M4 ∥ M5) → M6 → M7 → M8 → M9 → M10. Se M0 revelar mudanças grandes, replanejar M3 e M6 antes de continuar.
