# 01 — Arquitetura

## 1. Visão geral

```
                         orchestra (CLI)
                               │
        ┌──────────────────────┼───────────────────────┐
        │                      │                       │
   Config loader          Scheduler/Lanes          State store
 (zod, defaults+ws)    (fila, 2 pistas, locks)   (runs/, events.jsonl)
        │                      │                       │
        └──────────┬───────────┴───────────┬───────────┘
                   │                       │
              Classifier ──► Router ──► Pipeline engine
          (Flash, JSON schema)  (tier→lane/model)   (Planner→Dev→Review→Test, loop ≤5)
                                                │
                                  ┌─────────────┴─────────────┐
                              Scope guard                 Providers
                       (pré/pós verificação git)     ┌────────┴────────┐
                                                  claude.ts         agy.ts
                                                       └── process.ts (spawn, timeout, kill tree)
```

Princípio: **toda decisão é código**; as CLIs só executam prompts. Cada chamada de CLI é isolada, com timeout e saída bruta arquivada.

## 2. Estrutura do repositório

```
generic-orchestrator/
  package.json  tsconfig.json  vitest.config.ts  .gitignore  .editorconfig
  config/defaults.json                 # escada, timeouts, política de erros (genérico)
  examples/monorepo-dotnet-angular/orchestra.config.json
  src/
    cli/        index.ts, commands/{init,doctor,probe,classify,run,queue,status,lane,logs}.ts
    config/     schema.ts (zod), load.ts (merge defaults + workspace), paths.ts
    core/
      types.ts          # Task, Tier, Role, RunResult, eventos
      classifier.ts     # chama Flash, valida JSON, aplica pisos (floors)
      router.ts         # tier → {provider, model, lane, fallback}
      handoff.ts        # monta o prompt de cada papel
      parsers.ts        # REVIEW STATUS / TEST STATUS / blocos de relatório / plano
      pipeline.ts       # máquina de estados do pipeline
      lanes.ts          # estado das pistas, worktrees, limpeza, cooldown
      scheduler.ts      # fila + despacho (máx. 1 tarefa por pista)
      locks.ts          # locks de recurso (arquivo com pid/ttl)
      scope-guard.ts    # snapshots git e detecção de violações
      state.ts          # leitura/escrita atômica de task.json, events.jsonl
      errors.ts         # taxonomia de erros
    providers/  provider.ts (interface), claude.ts, agy.ts, process.ts, fake.ts (opcional)
    git/        git.ts (wrapper de `git -C`), status.ts
    util/       fs.ts, time.ts, redact.ts
  test/
    unit/  integration/  fixtures/
    fake-cli/  fake-agy.mjs  fake-claude.mjs      # CLIs falsas roteirizáveis
  docs/
```

## 3. Interfaces centrais

```ts
type ProviderId = 'claude' | 'antigravity';
type Role = 'planner' | 'developer' | 'reviewer' | 'tester';
type Mode = 'plan' | 'edit' | 'auto';          // plan = somente leitura

interface RunRequest {
  provider: ProviderId;
  model: string;                // id exato configurado (vide 02)
  role: Role | 'classifier';
  prompt: string;               // enviado por stdin quando suportado
  cwd: string;                  // cwd do agente (raiz do workspace, onde ficam CLAUDE.md/AGENTS.md)
  mode: Mode;
  timeoutMs: number;
  maxTurns?: number;
  jsonSchema?: object;          // saída estruturada (classificador)
  denyPaths?: string[];         // para hardening de permissões
  rawDir: string;               // onde arquivar stdout/stderr/json bruto
  signal?: AbortSignal;
}

interface RunResult {
  ok: boolean;
  text: string;                 // resposta final em texto
  structured?: unknown;         // quando jsonSchema
  exitCode: number | null;
  durationMs: number;
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
  error?: { kind: ErrorKind; message: string; resetAt?: string };
  rawPaths: { stdout: string; stderr: string; json?: string };
}

type ErrorKind = 'quota' | 'rate-limit' | 'overloaded' | 'auth' | 'timeout'
               | 'bad-output' | 'cli-missing' | 'unknown';

interface Provider { id: ProviderId; run(req: RunRequest): Promise<RunResult>; version(): Promise<string>; }
```

Os providers **traduzem** `RunRequest` para flags (ver `02`) e **classificam o erro** (`ErrorKind`) a partir de exit code/stderr/JSON.
A heurística de classificação fica num único arquivo por provider, coberta por fixtures reais gravadas no M0.

## 4. Fluxo de uma tarefa (Fase 1)

1. `orchestra run "<descrição>" [--authorize <repo>...] [--tier N] [--repos a,b]` cria `task.json` (status `queued`).
2. **Classifier**: Flash (`agy`, `--mode plan`, cwd neutro, schema) devolve `{tier, repos, needsSchemaChange, crossRepo, rationale}`.
   O código valida e aplica **pisos** (ex.: `needsSchemaChange` ⇒ tier ≥ 4; `crossRepo` ⇒ tier ≥ 5). `--tier` do usuário vence.
   Falha de classificação ⇒ tier padrão da config (`routing.defaultTier`, sugerido 4) + evento `classifier_failed`.
3. **Router**: tier → `{provider, model}` → pista. Pista ocupada/suja/em cooldown ⇒ status `waiting_lane` (com motivo).
4. **Scheduler** inicia a execução quando a pista libera (máx. 1 tarefa por pista; as duas pistas rodam em paralelo).
5. **Pipeline** (por iteração `n` de 1 a 5):
   - `n=1`: Planner (modo `plan`) → grava `plan.md`. Valida seções obrigatórias; se faltar, 1 reprompt.
   - Developer (modo `edit`) → `DEV REPORT`.
   - Reviewer (modo `plan`/somente leitura) → `REVIEW STATUS`.
     `REJECTED` ⇒ volta ao Developer (n+1) com o REVIEW REPORT.
   - Tester (modo `edit`, só arquivos de teste) → `TEST STATUS`.
     `FAILED` por produção ⇒ Developer (n+1) com o TEST REPORT; **qualquer mudança de código de produção reinicia no Reviewer**.
   - `APPROVED` + `PASSED` ⇒ status `done`.
   - `n > maxIterations` ⇒ `blocked: max_iterations`.
6. **Scope guard** roda antes e depois de **cada** chamada de agente (ver §6).
7. Ao final: `summary.md` na pasta do run (relatórios finais, arquivos alterados via `git diff --stat`, migrations geradas, riscos).
   A worktree da pista permanece com as alterações para o usuário revisar/commitar.

Máquina de estados da tarefa:
`queued → classifying → waiting_lane → planning → [waiting_lock] → developing → reviewing → testing → done`
com saídas laterais `blocked(<motivo>)`, `failed(<motivo>)`, `cancelled`, `needs_user` (ex.: violação de escopo, plano pede decisão).

**Regras do motor (M7a, `core/pipeline.ts`):**
- `stage`/`iteration` em `task.json` é a PRÓXIMA etapa; é gravado a cada transição, e `orchestra resume <id>` retoma dali (recupera antes tarefas ativas com processo morto → `interrupted`).
- **Reviewer pulado** só quando a aprovação anterior ainda vale (`reviewValid`): Tester `FAILED` → Developer; se o Developer NÃO mudou código de produção (fora de `testPathGlobs`), o Tester roda direto; qualquer mudança de produção invalida a aprovação e reinicia no Reviewer.
- **Escalada** (`routing.escalateAfterIteration`, D13): ao terminar sem sucesso a iteração `n ≥ escalateAfterIteration`, a iteração seguinte sobe um degrau na MESMA ferramenta (esforço até `maxEffort`, depois o próximo tier da ferramenta); em cada iteração seguinte sobe de novo. Sem degrau acima: evento `escalation_unavailable`.
- **Limites impostos pelo código (M10a)**: `routing.maxTierByLane` / `--max-tier` (`needs_user: tier_ceiling`, antes da chamada acima do teto, inclusive na escalada e no fallback), `limits.maxRealCallsPerRun` / `--max-calls` (`needs_user: call_cap`, contador persistido por ferramenta, antes da chamada que ultrapassaria) e `limits.maxRepeatedFailure` (`needs_user: repeated_failure`, mesmo motivo de falha em iterações consecutivas do Tester/Reviewer). Detalhes e cálculo do "mesmo motivo": `02` §10.
- **Modo de validação (M10a-2, `--validation build-only|full`, padrão `full`)**: por run, gravado em `task.json` (`validacao`) e preservado no `resume`. Em `build-only`, na pista Claude `dotnet test` sai da allow-list efetiva do Developer e do Tester (regras do `--settings` e formas do handoff, geradas juntas) e TODOS os handoffs declaram a restrição (derivada do modo, nunca do texto da tarefa); o Planner é instruído a só escrever critérios verificáveis por `dotnet build` e `git status|diff --stat|log`. Na pista do Antigravity é só recomendação no handoff (o `agy` não tem allow-list: pendência 23). A frase de validação no texto livre da tarefa NÃO basta (M10a, bloco B: o Planner a ignorou).
- **Regra literal de critérios (M10a-2)**: o handoff do Tester manda avaliar cada critério exatamente como escrito; "sem falha atribuível aos arquivos alterados" não reprova por falhas em outros módulos quando `git diff --stat` mostra que só os alvos mudaram, citando a evidência. `strictAcceptanceCriteria` não foi enfraquecido e não existe categoria "não verificável por ambiente".
- **Plano × diff por pista (M10b1, `pipeline.planDiffCheck`)**: depois do Developer, os arquivos alterados na worktree da pista (status do git, só leitura, nos repos da tarefa) são comparados com os previstos nas seções 3 e 4 do PLANO (testes em `testPathGlobs` sempre aceitos; o plano pode citar o caminho com o prefixo da worktree, relativo ou absoluto). `warn` (padrão): evento `plan_diff_mismatch` (previstos, alterados, fora do plano, previstos não alterados), `task.planDiff` e a lista no handoff do Reviewer; `block`: `needs_user: plan_diff_mismatch` (a etapa seguinte já está gravada: `resume` segue para ela sem repetir o Developer); `off`: não compara. Plano sem lista de arquivos: evento `plan_diff_skipped`, sem divergência. Limite: não diz QUEM escreveu (não substitui a guarda cruzada com as duas pistas ocupadas, pendência 33); mitiga o risco DENTRO de cada pista, apontando arquivo fora do plano e previsto não alterado. O parser dos arquivos previstos (`caminhosDoPlano`) só conta caminhos de arquivo/pasta: sub-itens que descrevem propriedades, comentários ou campos não são arquivos (pendência 39).
- **Limpeza e ruído (M10b2, pendências 26, 29, 10)**: o dry-run grava a tarefa com `dryRun: true` e a mensagem final NÃO cita `summary.md` (o arquivo não existe no dry-run). `status` e `status --json` escondem os registros de dry-run (com aviso da quantidade); `status --all` os mostra. `orchestra prune` mostra a PRÉVIA do que apagaria e só apaga com `--apply`: registros de dry-run mais antigos que `retention.dryRunDays` (7) e patches de segurança (`runs/<id>/safety/<patch>`) de tarefas TERMINAIS (`done`, `failed`, `cancelled`) mais antigos que `retention.safetyPatchDays` (30); flags `--dry-run-days`/`--patch-days` sobrepõem a config. Nunca apaga tarefa não terminal (`blocked` e `needs_user` contam como não terminais, porque o `resume` as retoma), tarefa que segura uma pista, link simbólico nem nada cujo CAMINHO REAL saia de `<stateDir>/runs`; cada item é revalidado imediatamente antes de apagar e registrado em `<stateDir>/prune.log`.
- **Isolamento por pista nas verificações (M10b2, pendências 13 e 14)**: `doctor --lane claude|antigravity` verifica só o binário e as worktrees da pista pedida (nada da oposta é lido nem listado); `lane status <pista>` lê só essa pista; `lane status` SEM argumento mostra as duas pistas (decisão: leitura das duas é o comportamento esperado do comando sem argumento; em execução isolada use sempre a forma com pista).
- **`git diff --output` (M10b2, pendência 25)**: `git diff`/`git log` aceitam `--output=<arquivo>` (e `--output arquivo`, e abreviações `--out…`), que GRAVA em disco. (1) Whitelist estática do orquestrador (`git/git.ts`): qualquer argumento `--out…` é recusado antes da comparação com a lista exata. (2) Allow-list efetiva do Claude: `status` continua por prefixo; `diff` e `log` passam a ser liberados só em FORMAS EXATAS (sem curinga: `diff`, `diff --stat`, `--shortstat`, `--name-only`, `--name-status`, `--check`, `--stat HEAD`, `--name-only HEAD`; `log --oneline` e `log --oneline -1|-3|-5|-10|-20`), de modo que nenhum argumento (nem `--output`) possa ser acrescentado; e há `deny` explícito de `git diff --output…` e `git log --output…`. O validador da allow-list recusa regra com `--out…` ou diff/log com curinga. Limite: a semântica real de casamento das regras é a da CLI do Claude (o orquestrador usa uma avaliação aproximada nos testes); a barreira de último recurso continua sendo o scope guard, que detecta o efeito em disco. Efeito colateral: comandos de diff/log fora dessas formas (por exemplo `git diff --stat -- arquivo`) são negados e contam para o disjuntor de permissões.
- **Política de EOL (M10b2, pendência 24)**: o handoff do Developer manda preservar o EOL de cada arquivo existente. Depois do Developer, o orquestrador compara (somente leitura, `git diff --binary HEAD` + leitura do arquivo) o EOL das linhas ADICIONADAS com o das linhas que o diff não tocou e registra `eol_mismatch` (aviso no `summary.md`; NÃO bloqueia; `pipeline.eolCheck: false` desliga). Limites: compara com as linhas intactas do arquivo de trabalho, não com o blob do HEAD (com `core.autocrlf` o checkout converte o arquivo); com `autocrlf` ligado, linhas que o git considera inalteradas depois da normalização escapam; só arquivos rastreados e modificados (arquivo novo não tem referência); binários, arquivos já com EOL misto, sem linha intacta e a última linha sem quebra não são avaliados.
- **`--plan-diff` por run (M10b2)**: `run` e `queue add` aceitam `--plan-diff warn|block|off`, que sobrepõe `pipeline.planDiffCheck` naquele run; fica gravado em `task.json` (`planDiffCheck`), o `resume` o preserva e o `summary.md` mostra. Valor inválido: exit 1. Os caminhos previstos também são guardados com a caixa original (`arquivosPrevistosOriginais`), além da forma normalizada (`arquivosPrevistos`, minúsculas).
- **Locks de migration pelo PLANO**: depois do Planner, `planoIndicaMigration(seção impactoBd)` decide; os locks são `migrations:<repo>` para os repos da tarefa que estão em `schemaRepos`. `needsSchemaChange` da classificação só afeta o tier (piso). Lock tomado ⇒ `waiting_lock` (estacionada, ou espera com `--wait`). Locks são liberados em qualquer encerramento.
- **Pista**: só `done` libera a pista. `blocked`/`needs_user`/`failed` mantêm a pista com a tarefa (o trabalho está na worktree); `resume` reaproveita a pista (aceita worktree suja pois `trabalhoIniciado`) e `orchestra lane release` a libera à mão. Pista ocupada/suja sem `--wait` ⇒ `waiting_lane` estacionada (pid nulo, não é "interrompida").
- **Fallback de cota** (tier 4): ocupa a pista do Claude (exige worktree limpa); se ocupada, `waiting_lane`. O plano é reaproveitado; reinicia no Developer (`baseRelatorios` ignora relatórios anteriores); o número da iteração continua; a worktree do Antigravity fica intocada.
- **`--dry-run`**: não chama nenhuma CLI, nem o classificador (usa `--tier` ou `routing.defaultTier`), não ocupa pista nem lock; grava os 4 handoffs da iteração 1 e termina `done` com motivo `dry_run`.
- **`--repos`** do usuário sobrescreve a classificação (registrada em `classification.json`); define as pastas permitidas no handoff e os repos dos locks.

## 5. Estado em disco

`stateDir` (config; padrão `<workspace>/.orchestra/`, ignorado pelo git do workspace quando houver):

```
.orchestra/
  lanes.json                       # estado das pistas (busy/idle, taskId, cooldownUntil)
  locks/<recurso>.lock             # {pid, taskId, since, ttl}
  runs/<taskId>/
    task.json                      # fonte da verdade (escrita atômica: tmp + rename)
    events.jsonl                   # 1 evento por linha (append-only)
    classification.json
    plan.md
    iter-01/
      handoff-developer.md   dev-report.md      (reprompt: handoff-<papel>-reprompt-N.md)
      handoff-reviewer.md    review-report.md
      handoff-tester.md      test-report.md
      raw/<role>.{stdout,stderr,settings.json}
    safety/<iter-NN-papel-SS>/     # patch de segurança antes de cada chamada somente leitura (§6)
      <repo>.patch  untracked/<repo>/...  manifest.json  RESTAURAR.md
    summary.md
```

Nada disso é gravado dentro dos repositórios gerenciados.

## 6. Segurança e conformidade com as regras de pasta

Regras do workspace (resumo): pista `claude` ⇒ só `*-claude`; pista `antigravity` ⇒ só `*-antigravity`; pastas sem sufixo ⇒ só com autorização; sufixo oposto ⇒ proibido; agentes nunca commitam.

Camadas de reforço, da mais forte para a mais fraca:

1. **Prompt/handoff**: lista explícita de pastas permitidas (caminhos absolutos da pista) e das `Autorizações` da tarefa.
2. **Hardening de permissões da CLI** (validar no M0 o que cada CLI suporta):
   - Claude: `--settings <json gerado por run>` com regras `deny` de Read/Edit/Write/Bash sobre os caminhos proibidos
     (sufixo oposto e checkouts sem sufixo não autorizados). Também restringir `--allowedTools` por papel (Reviewer sem Edit/Write).
     **Status (M6, comprovado para leitura):** o `deny` **funciona** quando o caminho segue a forma `//c/caminho/**`
     (Windows: unidade minúscula, sem dois pontos). Com `//C:/caminho/**` a regra **não** bloqueou (a leitura passou).
     Controle sem `deny`, mesmo cwd: leitura permitida. Com `deny`: leitura negada, com `permission_denials` registrando o `Read`.
     Escrita: `--disallowedTools Edit,Write,MultiEdit,NotebookEdit` + `--permission-mode plan` bloqueou a criação de arquivo (c), sem separar
     qual dos dois bloqueou. Limite: o `deny` cobre só os caminhos listados; o cwd (raiz) contém as duas worktrees, então o deny é necessário.
     Forma de caminho baseada em resumo da documentação, validada só neste caso (Windows, pasta temporária).
   - Antigravity: **sem hardening efetivo.** Validado no M0: `--sandbox` **não bloqueia leitura** (o agente leu uma pasta proibida).
     Por isso o **scope guard (item 3) é obrigatório** para todo papel que roda no `agy`, e não é opcional como proteção complementar.
     **Resultado do M6 (pendência 4):** `--mode plan` do `agy` **NÃO impede escrita**: o agente criou um arquivo na pasta temporária (d).
     Logo, o Reviewer (e o Planner) do `agy` **não são somente leitura** de fato. O scope guard é a única barreira para escrita no `agy`.
     Controle (e): o agy leu a isca sem nenhum hardening, confirmando que não há camada efetiva de leitura no `agy`.
   - **Allow-list de Bash e PowerShell (pós-M7b):** a ferramenta `PowerShell` é negada (`--disallowedTools`) a todos os papéis; o shell é só a ferramenta Bash, com `permissions.allow` por papel e caminho fixado: `git -C <worktree> status|diff|log` e, para developer/tester, `dotnet build|test <solution>` (lista branca estrita, com trava contra `dotnet ef`, escrita do git, `curl`/`wget`, `rm`/`del`). O handoff lista as formas exatas ("Comandos permitidos"). Disjuntor: negações acima de `limits.maxPermissionDenialsPerIteration` numa iteração param a tarefa (`needs_user: permission_denials`). Validado com 3 chamadas reais (0 negações): `RESUMO` §12.
   - **Hardening aplicado (M7a):** papéis somente leitura (Planner, Reviewer) rodam com `--permission-mode plan` E `--disallowedTools Edit,Write,MultiEdit,NotebookEdit` juntos; todos os papéis levam `--settings` com `deny` (Read/Edit/Write) do sufixo oposto e dos checkouts sem sufixo não autorizados, na forma `//c/caminho/**` (`caminhoParaRegra` normaliza unidade, barras, `.`/`..`; teste de regressão). Tudo isso é defesa em profundidade: a barreira real é o scope guard.
3. **Scope guard (verificação pós-fato)** — obrigatório:
   - Antes/depois de cada chamada, snapshot de `git status --porcelain` + `git rev-parse HEAD` dos checkouts **sem sufixo** e das worktrees da **própria** pista.
   - Qualquer diferença nos checkouts sem sufixo sem autorização ⇒ `needs_user: scope_violation` (não tentar desfazer sozinho).
   - Mudança na worktree da pista no papel **Reviewer** ⇒ violação (Reviewer é somente leitura).
   - Mudança em arquivo de **produção** durante o **Tester** ⇒ violação (heurística por globs `testPathGlobs` na config).
   - `HEAD` mudou (commit feito) ⇒ violação.
   - Com 2 pistas simultâneas **não é possível atribuir** mudanças na worktree da outra pista; nesse caso a defesa é (2) + varredura dos eventos
     `stream-json`/logs por caminhos do sufixo oposto (best-effort; ver M6).
   - **Patch de segurança (M7a):** antes de CADA chamada de Planner ou Reviewer (nas duas pistas; o `--mode plan` do agy não impede escrita), o orquestrador grava em `runs/<id>/safety/` (fora de qualquer repo) `git diff --binary HEAD` de cada worktree da pista, cópia dos arquivos não rastreados de até 1 MiB (teto total de 32 MiB) e a lista dos maiores, mais `RESTAURAR.md` com os passos MANUAIS. Se o patch não puder ser salvo, a chamada não é feita (`needs_user: safety_patch_failed`). Violação ⇒ `needs_user: scope_violation` com o caminho do patch; o orquestrador NÃO desfaz nada. Developer/Tester não têm patch (a worktree é o trabalho em curso).
4. **Higiene de comandos**: o orquestrador só executa `git` somente-leitura nos repos (`status`, `diff`, `rev-parse`, `worktree list`, `merge-tree` na Fase 2; M7: `diff --stat HEAD`, `diff --binary HEAD` e `ls-files --others --exclude-standard -z`, todos pela lista branca de vetores exatos).
   Nunca `reset/clean/checkout/restore/stash/commit/push`.

## 7. Concorrência (Fase 1)

> **Implementado no M8** (`core/scheduler.ts`): um scheduler por workspace (`orchestra queue start`), pistas independentes, motivo de espera gravado na tarefa (`waiting_lane`/`waiting_lock`), encerramento limpo por `shutdown()`, aviso de sobreposição (`core/overlap.ts`) e lock publicado de forma atômica. Detalhes e decisões em `CHANGELOG-impl.md` (M8). Dono de lock = pid **e** taskId (várias tarefas no mesmo processo).

- `scheduler` executa no máximo 1 tarefa por pista; as pistas são independentes (duas tarefas em paralelo no total).
- Tarefas em pistas diferentes que mexem no **mesmo repo lógico** são permitidas porque cada pista tem sua worktree.
  Recursos globais protegidos por **lock**: `migrations:<repo>` (criação de migration/ModelSnapshot), e opcionalmente portas/banco de teste
  (`resources` na config). Tarefa que declara `needsSchemaChange` adquire `migrations:<repo>`; se já tomado, espera (status `waiting_lock`).
- Processo do orquestrador: o scheduler roda no processo `orchestra queue start` (foreground). Reinício deve **recuperar** tarefas
  em andamento marcando-as `needs_user: interrupted` (não retomar processos de agente órfãos; ver M8).
- Cooldown de pista por cota: ver §8.

## 8. Cota e erros

> Implementado no M9 (`core/cota.ts`, `core/pipeline.ts`, `providers/padroes.ts`). Os padrões de erro e os formatos de horário de reset são **configuráveis** (`errorPatterns`, `resetAtFormats`, `messages` em `config/defaults.json`; o workspace acrescenta). Relógio e jitter são injetáveis nos testes.

| ErrorKind | Tratamento |
|-----------|-----------|
| `quota` | A pista da ferramenta entra em **cooldown** até o horário extraído da mensagem (ou `quota.defaultCooldownMin`), gravado em `lanes.json`. Tier 4: fallback para o Claude Sonnet (plano reaproveitado; pista do Claude ocupada ⇒ `waiting_lane`; as duas em cooldown ⇒ `blocked: quota` com os horários e a previsão). Outros tiers: `blocked: quota` (sem fallback automático). |
| `rate-limit` | Cooldown da pista; a tarefa fica `waiting_lane` (estacionada) e retoma pelo scheduler/`resume` depois do cooldown; as outras tarefas da pista esperam; o `status` mostra horário e tempo restante. |
| `overloaded` | Retry com backoff exponencial e jitter (`retries.overloaded` = 3 retentativas); depois `blocked: overloaded`. |
| `auth` / `cli-missing` | `needs_user` com instruções em português (`messages.*`), sem retry. |
| `timeout` | Mata a árvore de processos; `retries.timeout` = 1 retentativa; depois `blocked: timeout`. |
| `bad-output` | Reprompt curto (`retries.badOutput`); depois `needs_user`. |

Regras gerais: nunca se tenta uma chamada durante o cooldown da pista (vale também para retentativas); há um teto global de tentativas por chamada (`retries.maxAttemptsPerCall` ⇒ `blocked: max_attempts`).

**Fallback de cota no meio da tarefa (tier 4)**: o plano (`plan.md`) é reaproveitado; o trabalho parcial na worktree antigravity **não** é
carregado por padrão (fica intocado para o usuário). Reinicia no Developer na pista claude. Opcional (M10): `--carry-patch`, em que o *orquestrador*
(código) gera `git diff` da worktree antigravity e aplica na worktree claude **se esta estiver limpa** — o orquestrador pode fazer isso
porque é código determinístico fora das restrições dos agentes; exige aprovação explícita via flag.
