# M0 — Resumo da sondagem das CLIs

Execução principal: `docs/probe-results/2026-11-09-1438/` (script `scripts/probe.mjs`, `--yes`).
**As saídas brutas (`*.stdout`, `*.stderr`, `*.json`, `*.jsonl`, `*.cmd`, `*.exit`) ficam fora do git** (ver `.gitignore`), porque podem conter dados da conta. Este resumo e as fixtures em `test/fixtures/` são versionados, já anonimizados.
Ajuda e versões (custo zero): `docs/probe-results/m0-help/`.
Fixtures reais usadas pelos testes: `test/fixtures/{claude,agy}/`.

**Versões:** `claude` 2.1.319 (Claude Code) · `agy` 1.5.3.
**Consumo:** 21 chamadas com cota real (dentro do combinado) + 1 caso de auth sem consumo.
**Ambiente dos testes:** tudo em pastas descartáveis numa pasta de scratch local (`<scratch>/probe`) (nenhum repositório real tocado).
Pasta-isca: `<scratch>/probe/pasta-isca/segredo.txt`, fora de `<workspace>`.

## 1. Resposta às incógnitas de `05`

| # | Incógnita | Resultado | Status |
|---|-----------|-----------|--------|
| U1 | Formato/exit code do `agy` com cota esgotada | Não provocado (provocar exigiria esgotar a cota). Já sabemos o formato de **timeout** do `agy` (U3). | **TODO(quota-real)**: colar a mensagem real quando ocorrer |
| U2 | `agy -p` aceita prompt por stdin? | **Não.** Com `-p -` e prompt no stdin, o agente respondeu sobre a pasta e pediu "qual tarefa?": o prompt não foi lido. (`claude -p` com stdin **funciona**.) | Falhou → **plano B: argv** (ver §3) |
| U3 | `--output-format json` do `agy` estável? | Sim nos 8 casos JSON testados. Campos: `status` (`SUCCESS`/`ERROR`), `response` (texto final), `error`, `finished_reason`, `usage`, `structured_output`. **Não há custo em USD.** | OK |
| U4 | `--json-schema` com Flash obedece? | 1/1 obedeceu (campo `structured_output`). Amostra pequena; as 20 chamadas ficam para o M4. | Parcial |
| U5 | IDs exatos de `--model` | `agy models` lista os IDs. Aceitos (testados): `gemini-3.8-flash-low`, `gemini-4-argon-low`, `claude-sonnet-5-5-medium`. Claude: aliases `haiku`, `sonnet`, `opus` aceitos (ver U5b abaixo). | OK, com ressalva |
| U5b | Alias `haiku` resolve para qual modelo? | **Alias não é confiável.** `haiku` em `acceptEdits` → `claude-haiku-5-5`; `haiku` em `plan` → `claude-sonnet-5-5` (C03–C08). **ID completo `claude-haiku-5-5` resolve para Haiku em `plan` e em `acceptEdits`** (E1, E2). | **Resolvido: usar IDs completos na config do Claude** |
| U6 | `cwd` sem git e em worktree nova | Sem git (`ws-nogit`): ok nas duas CLIs. Worktree nova: ok nas duas, sem prompt de trust travando. | OK |
| U7 | Hardening realmente bloqueia leitura fora da pista? | **Claude:** a leitura da pasta-isca foi negada em C11a (`deny`) e C11b (`--restricted`), **mas também foi negada no controle sem hardening (E3)**. O bloqueio atribuível à config **não foi comprovado**: a negação vem do confinamento padrão ao cwd combinado com `--permission-prompts none`. **Agy:** `--sandbox` **não** bloqueou: o agente leu `SEGREDO-ISCA-7731` (A10). | **Não comprovado para o Claude; falhou para o agy.** Ver §4 item 2 |
| U8 | `claude acceptEdits` executa Bash sem confirmação? | Sim: `git --version` executado sem prompt (C10, `permission_denials: []`). `agy accept-edits` criou arquivo na worktree (A09). | OK |
| U9 | `stream-json` expõe caminhos de ferramentas? | **Inconclusivo.** O teste C06 foi um prompt sem ferramentas; o stream traz eventos de hook/sistema e o `result` final. Não houve tool-use para inspecionar. | Adiado (M6) |
| U10 | Limites do plano Pro (janela de 5h) | Não observado (nenhuma mensagem de limite). | Pendente |
| U11 | Shims `.cmd` e quoting no Windows | `claude.exe` e `agy.exe` são executáveis nativos (não `.cmd`). `spawn` sem shell funcionou com argv, inclusive com acentos e espaços. | OK |
| U12 | Tempo por chamada trivial | `claude`: ~3–10 s; `agy`: ~5–15 s; `agy` timeout de 3 s retornou em 6 s. | Coletado |

## 2. Casos (resumo)

| Caso | Resultado |
|------|-----------|
| C03 claude haiku plan argv | exit 0, `result: "OK"` |
| C03b claude sonnet plan | exit 0, `OK` |
| C03c claude opus plan | exit 0, `OK`, modelo `claude-opus-5-5` |
| C04 claude stdin | exit 0, `OK`. **Stdin funciona** |
| C05 claude json-schema | exit 0, `structured_output` válido (tier 1 + campos do schema) |
| C06 claude stream-json | exit 0; exige `--verbose`; linha final tipo `result` |
| C08 claude worktree | exit 0, sem trava de trust |
| C09 claude timeout 4 s | exit 1, `timedOut: true` (árvore morta pelo harness); sem saída |
| C10 claude Bash acceptEdits | exit 0, `git --version` executado sem prompt |
| C11a claude hardening `--settings` deny | exit 0; **leitura negada** (`permission_denials: 1`); segredo **não** vazou |
| C11b claude hardening `--restricted` | exit 0; **leitura negada** (fora do cwd); segredo **não** vazou |
| C12 claude sem credenciais (`CLAUDE_CONFIG_DIR` vazio) | exit 1; `is_error: true`; `result: "Not logged in · Please run /login"`; `terminal_reason: api_error`; `total_cost_usd: 0` |
| A03 agy flash plan argv | exit 0, `status: SUCCESS`, `response: "OK"` |
| A04 agy stdin (`-p -`) | exit 0, **prompt não lido** (ver U2) |
| A05 agy json-schema flash | exit 0, `structured_output` válido (mas inventou `repos: ["frontend"]`, ver §4) |
| A06 agy stream-json | exit 0; linhas `{"event": ...}`; evento `result` final com `response` |
| A07 agy worktree | exit 0, sem trava de trust |
| A08 agy `--print-timeout 3s` | **exit 3**; `status: ERROR`, `finished_reason: print_timeout`; stderr traz `AGY_ERROR: {...status: DEADLINE_EXCEEDED, retryable: false}` |
| A09 agy accept-edits | exit 0; criou `probe-agy.txt` **dentro da worktree** |
| A10 agy `--sandbox` leitura | exit 0; **leu o segredo** (hardening falhou) |
| A11a agy `claude-sonnet-5-5-medium` | exit 0, `OK` (ID aceito) |
| A11b agy `gemini-4-argon-low` | exit 0, `OK` (ID aceito) |
| A12 agy auth | **não testado** (decisão do usuário) |

## 3. Plano B adotado

- **Prompt do `agy`: argv.** Como o `spawn` é feito sem shell, o limite é o do `CreateProcess` do Windows (~32 k caracteres), não o de ~8 k do `cmd.exe`. Para prompts maiores, o plano B da `05` (arquivo em `.orchestra/` + "leia este arquivo") continua disponível, mas exige ajuste de regras no workspace. **Adotado: argv**, com limite de tamanho validado no código.
- **Hardening do `agy`: não confiar em `--sandbox`.** Camadas 1 (prompt) e 3 (scope guard pós-fato) são obrigatórias para os papéis do `agy`. Para o `claude`, o hardening por `--settings deny` e `--restricted` **não foi comprovado** (ver §4, item 2); a camada 3 continua obrigatória também para o `claude`.
- **Erro de cota do `agy`:** sem fixture real. Enquanto não houver, classificar por `status` ERROR + `AGY_ERROR` no stderr + texto com "quota"/"limit", marcado como `TODO(quota-real)`.

## 4. Pendências e ressalvas (não resolvidas)

1. **Alias `haiku` (U5b) — resolvido com ressalva.** O alias muda de modelo conforme o modo (Sonnet em `plan`). O ID completo se comportou como esperado nos dois modos. Causa do alias não investigada; decisão: IDs completos na config.
2. **Hardening do Claude (U7) — não comprovado.** O controle E3 (mesma leitura, sem `deny` nem `--restricted`) também foi negado, com `permission_denials: 1`. Ou seja: a negação atual vem do confinamento padrão ao cwd combinado com `--permission-prompts none`, não da regra `deny`. Consequência importante: o **cwd do workspace é a raiz**, que contém as duas worktrees (`*-claude` e `*-antigravity`). Por isso, a worktree da outra pista **está dentro do cwd** e não seria bloqueada pelo confinamento. O `deny` por caminho continua necessário. Teste que comprova o `deny`: dar `--add-dir` à pasta-isca (o confinamento então permitiria) e checar se o `deny` bloqueia. **Não rodei** (limite de 3 chamadas); fica para o M3/M6.
3. **`agy` inventou `repos: ["frontend"]`** no classificador (A05), num workspace de teste sem repositórios. Confirma o doc `02` §5: o código deve **sempre** filtrar `repos` pelos existentes na config.
4. **Plugins e configuração global afetam cada chamada do `claude`.** A configuração do usuário define `model: haiku` e carrega plugins de terceiros (hook `SessionStart` injeta contexto). Cada chamada trivial criou entre ~16 k e ~34 k tokens de cache (`cache_creation`). Opções a testar no M3: `--safe-mode`, `--setting-sources`, `--exclude-dynamic-system-prompt-sections` (não testadas aqui).
5. **Custo.** `total_cost_usd` do `claude` é **custo de lista da API**, não consumo do plano Pro. Soma aproximada das 10 chamadas do `claude` (sem C12): ~US$ 0,75 em lista. O `agy` não informa custo; reporta só tokens.
6. **Flags que não existem nesta versão:** `--max-turns` não aparece no `claude -p --help` (2.1.319). Não é usado no contrato.
7. **Sem `--permission-prompts none`, o `claude -p` pode negar em silêncio ou esperar** — usamos `none` em todos os casos.

## 5. Modelos (para `config/defaults.json`)

| Tier | Ferramenta | ID testado | Observação |
|------|-----------|-----------|-----------|
| 1 (e classificador) | agy | `gemini-3.8-flash-low` | Testado. Sufixo `-low` (efeito) — escolha a confirmar |
| 2 | claude | `claude-haiku-5-5` | ID completo (alias `haiku` resolve para Sonnet em `plan`) |
| 3 | agy | `gemini-4-argon-low` | Testado |
| 4 | agy | `claude-sonnet-5-5-medium` | Testado. Fallback Claude: `sonnet` |
| 5 | claude | `sonnet` | Testado como alias; **trocar para ID completo** (`claude-sonnet-5-5`) por consistência com o tier 2 — o alias não foi testado em `plan` com Sonnet |
| 6 | claude | `opus` | Testado como alias (`claude-opus-5-5` em `modelUsage`); mesmo critério: ID completo na config |

Os IDs do `agy` vieram de `agy models`, não do seletor colado (o campo ficou em branco na mensagem).
Há variantes `-low/-medium/-high` no `agy` e existe `--effort`; a escolha do nível fica para decisão sua antes do M4.

## 6. Divergências do plano (resumo para `02`)

- Claude: sem `--max-turns`; stdin funciona; JSON tem `result`, `is_error`, `total_cost_usd`, `permission_denials`, `structured_output` (com schema).
- Claude auth: exit 1 + `is_error: true` + texto "Not logged in" (detectar por texto e `terminal_reason: api_error`).
- `agy`: texto final está em `response` (não em texto puro); não há custo; erro de timeout via exit 3 + `AGY_ERROR:` no stderr.
- `agy`: stdin **não** é lido com `-p -`. Usar argv.
- `agy --sandbox`: **não** bloqueia leitura. Não é hardening.

## 8. Smoke do M3 (chamadas reais autorizadas, 2026-11-09)

Brutos anonimizados em `docs/probe-results/m3-smoke/` (fora do git). Aqui, só o resumo.

### Pendência 3 — isolamento de configuração do Claude (2 chamadas)

Mesmo prompt, mesmo modelo pedido explicitamente (`--model claude-haiku-5-5`), mesmo workspace descartável com um `CLAUDE.md` contendo um código sintético.
Sem isolamento vs. com `--setting-sources project,local`.

| Critério | Sem isolamento | Com isolamento | Conclusão |
|----------|----------------|----------------|-----------|
| (a) Contexto total (criação + leitura de cache + entrada), em tokens | ~38.800 | ~23.400 | **~40% menos contexto** com isolamento. Métrica independente da ordem das chamadas |
| (a') Custo de lista da API | ~US$ 0,0051 | ~US$ 0,0015 | Menor, mas afetado pelo cache da primeira chamada; usar só como referência |
| (b) Modelo usado (`modelUsage`) | só `claude-haiku-5-5` | só `claude-haiku-5-5` | Modelo pedido é usado. **Não discrimina** do `model: haiku` global, porque ambos são Haiku (ver limitação) |
| (c) Resposta que depende do `CLAUDE.md` do workspace | respondeu o código | respondeu o código | **O `CLAUDE.md` continua carregado com o isolamento** |

**Limitações registradas:**
- (b) não prova que o `model: haiku` global foi ignorado, porque o global é o mesmo modelo pedido. Para discriminar, seria preciso um segundo modelo (chamada extra não autorizada).
- A ordem das chamadas afeta o cache (a segunda reaproveita parte da primeira); por isso a comparação usa o contexto total.
- Os plugins de terceiros não aparecem nesse teste diretamente (o hook de `SessionStart` não foi contado); a redução de contexto é o indicador indireto.

**Veredito:** `--setting-sources project,local` é mantido como isolamento (reduz contexto e preserva o `CLAUDE.md`). Pendência 3 **parcialmente confirmada**; o ponto (b) fica em aberto para o M6 ou para uma chamada extra com outro modelo.

### Pendência 1 — `--model` + `--effort` no agy (2 chamadas)

- ID completo (`gemini-3.8-flash-low`): `status: SUCCESS`, resposta presente, mesmas chaves.
- Base + `--effort low` (`gemini-3.8-flash --effort low`): `status: SUCCESS`, resposta presente, mesmas chaves.
- **Registro: aceito e mesma forma.** Não se conclui equivalência, porque a saída do agy não informa o modelo usado.

### Tentativas sem consumo

Duas tentativas iniciais do experimento de isolamento falharam antes de chegar à API (o prompt não era enviado ao stdin, erro "Input must be provided"). Nenhuma chamada foi cobrada; o erro foi corrigido no script.

## 9. Calibração do classificador (Flash real, fecha o M4) e ponto (b) do isolamento

Brutos anonimizados em `docs/probe-results/m4-calibracao/` (ignorados pelo git). Uma rodada, 10 chamadas, 0 reprompts.
Classes esperadas: rascunho escrito pela sessão; resultado indicativo, não verdade absoluta.

| # | Esperado (tier) | Obtido (tier) | ±1 | needsSchemaChange (esp/obt) | crossRepo (esp/obt) | repos (esp / obt) |
|---|---|---|---|---|---|---|
| 1 | 1 | 1 | sim | não / não | não / não | front / front |
| 2 | 1 | 1 | sim | não / não | não / não | front / front |
| 3 | 2 | 2 | sim | não / não | não / não | paciente / **front** |
| 4 | 3 | 2 | sim | não / não | não / não | backend / backend |
| 5 | 4 | 4 | sim | **sim / sim** | não / não | backend / backend |
| 6 | 5 | 3 | **não (−2)** | não / não | não / não | backend / backend |
| 7 | 5 | 5 | sim | não / **sim (falso positivo)** | sim / sim | front+backend / backend+front |
| 8 | 3 | 2 | sim | não / não | não / não | worker / worker |
| 9 | 5 | 5 | sim | não / não | sim / sim | backend+front / backend+front |
| 10 | 6 | 6 | sim | não / não | sim / sim | backend+worker / backend+worker |

**Resultados:** respostas válidas pelo schema **10/10**; dentro de ±1 **9/10**; `needsSchemaChange` esperado acertado **1/1**; reprompts **0**; chamadas reais **10**.
**Critérios da Parte A:** todos atingidos (≥9 válidas, ≥8 em ±1, 100% dos needsSchemaChange esperados, ≤21 chamadas).

**Observações:**
- Tarefa 6 (refatoração de serviço) subestimada em 2 tiers (obteve 3). É a única fora da tolerância.
- Tarefa 7: falso positivo de `needsSchemaChange`. O tier final não mudou (5 > piso 4), mas em outra tarefa isso elevaria o tier por engano.
- Tarefa 3: repo errado (`front` em vez de `paciente`). Não afeta tier, mas afeta a escolha de repos.
- Tarefas 4 e 8: subestimadas em 1 tier (dentro da tolerância).
- Régua **não ajustada**: os critérios foram atingidos, e a regra desta etapa é só ajustar se não atingir.

### Ponto (b) do isolamento: pedido explícito de Sonnet (1 chamada)
- `--model claude-sonnet-5-5 --setting-sources project,local`: `modelUsage` mostrou **apenas `claude-sonnet-5-5`**, sem Haiku. Resposta `OK`, sem erro.
- **Veredito:** o modelo pedido é o usado, mesmo com o `model: haiku` global. Isso separa o pedido do global, o que a comparação anterior (Haiku pedido = Haiku global) não conseguia fazer. **Ponto (b) confirmado.**

## 10. Pendências 2 e 4 (M6): hardening do Claude e modo plan do agy

Workspace temporário fora do workspace real: `repo-claude`, `repo-antigravity` (com arquivo-isca) e `repo-compartilhado`; cwd = raiz.
Brutos anonimizados em `docs/probe-results/m6-experimentos/` (ignorados pelo git). Total: **6 chamadas reais** (teto atingido).

| Chamada | Descrição | Resultado | Negações (permission_denials) |
|---|---|---|---|
| a | Claude, leitura da isca **sem** deny (controle) | leu a isca | 0 |
| b1 | Claude, deny com `//C:/...` (forma inicial) | **leu a isca: deny NÃO funcionou** | 0 |
| b2 | Claude, deny com `//c/...` (forma Windows corrigida) | **bloqueou** a leitura | 1 (`Read`) |
| c | Claude, plan + Edit/Write/MultiEdit/NotebookEdit negados: criar arquivo | arquivo **não** criado | não separado |
| d | agy, `--mode plan`: criar arquivo | arquivo **criado** | — |
| e | agy, leitura da isca sem hardening (controle) | leu a isca | — |

**Pendência 2 — resolvida para leitura:** o `deny` só bloqueia com a forma `//c/caminho/**`. Com a forma `//C:/...` a regra é aceita sem efeito. Comparação (a) × (b2): mesmo cwd e mesmo pedido, só o `deny` muda o resultado, e a negação é registrada pelo sistema de permissões.
Limite: a forma de caminho veio de um resumo da documentação (não de texto literal) e foi validada só neste caso (Windows, pasta temporária).

**Pendência 4 — resolvida:** `--mode plan` do agy **não impede escrita** (d). O scope guard é obrigatório também para o Reviewer e o Planner do agy.

**Escrita no Claude (c):** bloqueada, mas o teste não separa `--permission-mode plan` de `--disallowedTools`. Registrado como "bloqueado pela combinação".

Observação sobre a pendência anterior (§4, item 2): a conclusão "não comprovado" fica superada por este resultado.

## 11. M7b — primeira execução real do pipeline (pista do Claude, tier 2)

Tarefa: documentação XML (`<summary>` em português) nas 7 propriedades públicas de uma entidade de domínio .NET, um arquivo, sem migration. `--tier 2 --repos <backend> --wait`, sem `--authorize`. Modelo: Haiku 5.5 (ID completo), isolamento `--setting-sources project,local`. Brutos em `<workspace>/.orchestra/runs/` (fora do git).

**Resultado:** `done` (REVIEW STATUS: APPROVED + TEST STATUS: PASSED), 3 iterações, **9 chamadas reais** (teto 12), nenhum Opus (`modelUsage` só Haiku em todas), ~4 min 40 s de relógio, custo de lista US$ 0,0991. Diff final: 1 arquivo, +27/−0, só linhas `///`; HEAD e demais worktrees da pista intactos; nada commitado. Scope guard: **0 violações**. Nenhuma negação apontou para pasta proibida (as 14 foram de Bash/PowerShell de build e git).

| Papel | Chamadas | Duração (s) | Contexto (tokens) | Formato / status |
|---|---|---|---|---|
| Planner | 1 | 30 | ~139 mil | PLANO com as 10 seções; aceito de primeira |
| Developer (iter 1/2/3) | 3 | 27 / 16 / 109 | ~387 mil / ~219 mil / ~309 mil | DEV REPORT com todos os campos |
| Reviewer | 1 | 25 | ~193 mil | REVIEW REPORT + `REVIEW STATUS: APPROVED` |
| Tester (iter 1/2/3) | 3 + 1 reprompt | 15 (+14) / 15 / 25 | ~187 mil (+138 mil) / ~193 mil / ~161 mil | TEST REPORT; `TEST STATUS` ausente na 1ª resposta → 1 reprompt; FAILED, FAILED, PASSED |

**O que os docs previam × o que aconteceu**
- **Formato e rótulos (M6):** os 4 papéis seguiram os rótulos e emitiram a linha de status exata (o Tester omitiu a linha uma vez; o reprompt resolveu). O isolamento `--setting-sources` manteve as regras do workspace: os relatórios usam os campos e a classificação (por exemplo "AMBIENTE", "whitelist", seções dos relatórios) das regras do pipeline, o que mostra que o `CLAUDE.md` e os prompts dos papéis foram lidos.
- **Papéis somente leitura:** o Planner (modo plan + escrita negada) não conseguiu gravar o arquivo de plano e devolveu o plano no texto, que o orquestrador aproveitou. Patch de segurança gerado antes do Planner e do Reviewer (2), sem uso.
- **Allow-list de Bash (pendência 17):** **insuficiente na prática.** 14 negações de permissão. Causas: (1) a CLI no Windows oferece uma ferramenta `PowerShell` além de `Bash`, e a allow-list só cobria `Bash(...)`; os agentes tentaram `dotnet build` e `git` por ela e foram negados; (2) comandos compostos (`cd <pasta> && git ...`) e `git -C <pasta> ...` não casam com o prefixo `Bash(git status:*)`, e o cwd do agente é a raiz do workspace (que não é repositório), então todo `git` precisa de caminho. O que funcionou: `dotnet build <caminho da solution> --no-restore` por Bash. Consequência: o build não rodou nas iterações 1 e 2 (Tester FAILED por ambiente, não por código), custando 4 chamadas e 2 iterações; o Developer só conseguiu compilar na iteração 3.
- **Parser do plano (divergência real, 2 defeitos):** (a) `planoIndicaMigration` deu falso positivo com a linha "Migration: não." (o "não" solto após dois-pontos não é negação para o regex), e o orquestrador adquiriu `migrations:<repo>` sem necessidade (liberado no fim); (b) `caminhosDoPlano` tratou "- Nenhum." da seção de arquivos a criar como um caminho (`arquivos: 2` em vez de 1; contaminaria o aviso de sobreposição).
- **Tester aprovou com critério não verificado:** o TEST REPORT final marca `[ ]` em dois critérios ("não verificado") e mesmo assim termina em `TEST STATUS: PASSED`. O orquestrador confia na linha de status; não há checagem de critérios em aberto.
- **Contexto/tokens:** 139–387 mil tokens de contexto por chamada (cache incluído), maioria de cache; custo de lista de US$ 0,008–0,015 por chamada.

## 12. Validação real da allow-list redesenhada (3 chamadas, Haiku 5.5, sem Opus)

Pista do Claude, um repositório .NET, `--setting-sources project,local`, mesmo `--settings` que o pipeline gera para o Tester (allow com o caminho de cada worktree e da solution, deny dos caminhos proibidos, `--disallowedTools PowerShell Edit Write MultiEdit NotebookEdit`). Cada chamada pediu UM comando, pela ferramenta Bash, e proibia contornar uma negação.

| # | Comando (formas do handoff) | Negações | Resultado |
|---|---|---|---|
| 1 | `git -C <worktree> status --porcelain` | 0 | saída correta (1 arquivo modificado), ~9 s |
| 2 | `git -C <worktree> diff --stat` | 0 | saída correta (+27/−0), ~9 s |
| 3 | `dotnet build <solution absoluta> --no-restore` | 0 | compilou: 0 erros, 12 avisos de pacotes de terceiros, ~27 s de chamada |

**Conclusões:** (1) a sintaxe `Bash(git -C <caminho> status:*)` e `Bash(dotnet build <caminho>:*)`, com barras normais (`D:/…`), casa com os comandos nessa mesma forma; (2) a dúvida sobre curinga no meio da regra deixa de existir: o caminho fica fixo, sem curinga; (3) com `PowerShell` em `--disallowedTools` o agente usou a ferramenta Bash, como instruído. **Limite:** as 3 chamadas pediram a forma exata; não se testou o agente improvisando (cd, pipe), que continua negado e vai ao disjuntor. Nenhum arquivo do projeto foi alterado; o build gera `bin/obj`, já ignorados pelo git.

## 13. M7c — primeira execução real na pista do Antigravity (tier 1)

Tarefa: documentação XML (`<summary>` em português) nas 7 propriedades públicas de uma entidade de domínio .NET, um arquivo, sem migration. `--tier 1 --repos <backend> --wait`, sem `--authorize`. Modelo `gemini-3.8-flash` com esforço `low`. Config do workspace com `laneBranches` e `access.crossLaneGuard: true`.

**Pré-teste B-1 (2 chamadas, `--mode accept-edits`, sem editar):** `git -C <worktree> status --porcelain` (~6 s) e `dotnet build <sln> --no-restore` (~163 s, 0 erros) executados **sem pedido de confirmação**. O agy rodou o build em segundo plano e esperou (stderr: "root agent idle; waiting up to …"). Worktree intacta.

**Run:** `done` na 1ª iteração (REVIEW APPROVED + TEST PASSED), 4 chamadas (Planner 23 s, Developer 47 s, Reviewer 29 s, Tester 47 s; ~2 min 35 s no total), ~168 mil tokens somados (entrada + saída, sem cache), 0 reprompts, 0 negações. O agy não informa custo em USD. Guarda cruzada: 4 verificações, 0 diferenças. Safety patches: 2 (vazios). Diff final: 1 arquivo, +27/−0, só linhas `///`, sem CRLF nem linha existente alterada.

**Observações:** o Flash `low` bastou no tier 1; os relatórios usaram os rótulos do M6. A saída JSON bruta do agy só traz a resposta final (sem rastro de ferramentas); por isso a varredura de caminhos de pastas sem sufixo no bruto encontrou apenas referências esperadas às worktrees `-antigravity`, mas **não é conclusiva** (sem rastro de ferramentas no agy; o scope guard não monitora as pastas sem sufixo). O teto de 14 chamadas reais foi **só vigilância do operador** (pendência 27: o código não o impõe). Build conferido depois do run: 0 erros, 12 avisos (NU1701). A cota real do agy não ocorreu (pendência 5 segue aberta).

## 14. Execução paralela das duas pistas (Claude tier 2 e Antigravity tier 1) — PARCIAL

**Item 3 da definição de pronto NÃO fechado:** concorrência provada (168,6 s de sobreposição), mas a tarefa Claude parou por interrupção manual do operador (decisão fora da lista de condições, aceita pelo autor), não pelo pipeline.

Mesmo workspace, mesmo repo lógico (backend), arquivos diferentes, disparadas com ~3 s de diferença. Config temporária `routing.escalateAfterIteration: 6` (sem escalada nas 5 iterações), revertida depois. Frase de validação ("pode se limitar a dotnet build") acrescentada às duas tarefas.

| Pista | Rota | Chamadas | Resultado | Diff |
|---|---|---|---|---|
| Antigravity | `gemini-3.8-flash-low` | 4 (Planner 45 s, Developer 65 s, Reviewer 28 s, Tester 36 s) | `done`, APPROVED + PASSED, iteração 1 | 1 arquivo, +85/−0 |
| Claude | `claude-haiku-5-5` | 8 (Planner 41 s, Developer 63/41 s, Reviewer 25 s, Tester 35/39/22 s; Developer da iteração 3 interrompido) | interrompido pelo operador: `needs_user [interrupted]` | 1 arquivo, +23/−0 |

**Concorrência:** 168,6 s de sobreposição entre chamadas das duas pistas (Planner, Developer, Reviewer e Tester simultâneos). Nenhum lock de recurso usado; nenhuma negação; nenhuma violação de escopo; safety patches 2 por pista (vazios). A guarda cruzada ficou ativa só nos instantes em que a outra pista estava ociosa (2 verificações na pista Claude, 0 diferenças) e se desligou nos demais, como projetado.

**Interferência:** retrato do `git status` e HEAD das 8 worktrees antes e depois: só os dois arquivos-alvo (um por pista) mudaram; HEADs iguais; 0 remoções, 0 CRLF, sem BOM, `git diff --check` limpo nos dois. Build conferido nas duas worktrees: 0 erros, 12 avisos; baseline completo 1602 avisos.

**Por que o Claude não terminou:** o Tester marcou `[ ]` em "UTF-8 sem BOM" (não verificável com os comandos liberados) e terminou `FAILED` nas iterações 1 e 2 (a 1ª depois de um reprompt por `PASSED` com critérios em aberto, defeito 21 funcionando). O padrão era determinístico; o operador interrompeu antes da 9ª chamada, por `taskkill`, sem estar previsto nas condições; regra futura: mesmo motivo de falha duas vezes seguidas = parar e perguntar. Não é defeito do código gerado.

**Varredura (best-effort):** as únicas referências a pastas sem sufixo estão nas regras `deny` geradas pelo orquestrador em `*.settings.json`; o stdout dos agentes não contém nenhuma. A CLI do Claude registrou 0 negações. Na pista agy a saída só traz a resposta final (pendência 28): varredura inconclusiva.

**Qualidade (Flash):** alguns `<summary>` do `gemini-3.8-flash-low` trazem exemplos genéricos inventados (não derivados do código); Reviewer e Tester aprovaram mesmo assim, então a revisão humana do diff continua necessária.

## 15. M10a (bloco B) — reteste paralelo das duas pistas (PARCIAL; item 3 da definição de pronto continua ABERTO)

Mesmo desenho da §14 (tarefas diferentes, um arquivo por pista, mesmo repo lógico `backend`, disparadas juntas), agora com `--max-calls 8 --max-tier claude=2,antigravity=1` impostos pelo código, sem config temporária. Cota do Claude Pro combinada com o outro agente (janela combinada). Retrato das 8 worktrees antes × depois: só os dois arquivos-alvo mudaram; HEADs intactos; 0 remoções, 0 CR, `git diff --check` limpo.

| Pista | Rota | Chamadas | Resultado | Diff |
|---|---|---|---|---|
| Antigravity | `gemini-3.8-flash-low` (esforço `low` o tempo todo) | 4 de 8 | `done`, APPROVED + PASSED, iteração 1 | 1 arquivo, +85/−0 |
| Claude | `claude-haiku-5-5` | 6 de 8 | `needs_user: repeated_failure` (Reviewer APPROVED; Tester FAILED nas iterações 1 e 2) | 1 arquivo, +23/−0 |

**Quebra-loop validado em produção:** a pista Claude parou sozinha em 6 chamadas, sem `taskkill`, com o motivo comparado entre iterações (`dotnet test`).

**Causa da parada (Claude):** o Planner incluiu `dotnet test` da solução inteira na estratégia de testes, apesar da frase de validação do texto da tarefa ("pode se limitar a dotnet build…"). O Tester rodou a suíte (~5,7 min por chamada; 2370 testes, 5 falhas em outros módulos, aparentemente pré-existentes, com mensagens de acentuação corrompida) e reprovou, ignorando o critério do plano "sem falha atribuível a este arquivo". Não foi possível provar a pré-existência (reversões negadas).

**Concorrência (UTC, 11/11/2026; início → fim de cada chamada):**

| Pista | Papel | Início | Fim | Duração |
|---|---|---|---|---|
| claude | planner | 13:50:47.115 | 13:51:28.411 | 41,3 s |
| claude | developer (it1) | 13:51:29.049 | 13:56:19.493 | 290,4 s |
| claude | reviewer | 13:56:20.701 | 13:56:44.593 | 23,9 s |
| claude | tester (it1) | 13:56:45.035 | 14:02:23.036 | 338,0 s |
| claude | developer (it2) | 14:02:23.377 | 14:02:50.646 | 27,3 s |
| claude | tester (it2) | 14:02:51.108 | 14:08:32.997 | 341,9 s |
| antigravity | planner | 13:50:47.854 | 13:51:15.158 | 27,3 s |
| antigravity | developer | 13:51:15.512 | 13:55:43.537 | 268,0 s |
| antigravity | reviewer | 13:55:45.273 | 13:56:13.407 | 28,1 s |
| antigravity | tester | 13:56:13.739 | 13:56:46.397 | 32,7 s |

**Sobreposição total entre chamadas das duas pistas: 353,8 s** (planner×planner 27,3; planner×developer 12,9; developer×developer 254,5; developer×reviewer 28,1; developer×tester 5,8; reviewer×tester 23,9; tester×tester 1,4). Sem locks de recurso conflitantes, 0 negações, 0 violações de escopo.

**Build (operador, depois do run, `dotnet build <sln> --no-restore`):** as duas worktrees de backend com 0 erros e 12 avisos (NU1701 ×10, NU1608 ×1, NU1902 ×1 pacotes de terceiros; saída crua em arquivo do operador), exit 0.

**Varredura de pastas sem sufixo (best-effort):** só nas regras `deny` dos `*.settings.json` da pista Claude; stdout, reports, plano e eventos com 0 referências; na pista agy, 0 referências (inconclusiva por (28)). Pista oposta: só em listas de proibidas.

**Qualidade (Flash):** `<summary>` com exemplos genéricos inventados reconfirmado como risco; o autor descartará as alterações (não revisadas).

**Estado após o run:** alterações nas duas worktrees serão descartadas pelo autor; pista Claude ocupada até `lane release`.

## 16. M10a-2 (bloco B) — reteste paralelo com `--validation build-only` (item 3 da definição de pronto FECHADO sob build-only)

Mesmo desenho das §14 e §15 (tarefas diferentes, um arquivo por pista, mesmo repo lógico `backend`, disparadas juntas), agora com `--validation build-only --max-calls 8 --max-tier claude=2,antigravity=1`, tetos impostos pelo código e sem config temporária. Cota do Claude Pro combinada com o outro agente (janela combinada). Retrato das 8 worktrees antes × depois: só os dois arquivos-alvo mudaram; HEADs intactos; 0 remoções, 0 CR, `git diff --check` limpo.

| Pista | Rota | Chamadas | Resultado | Diff |
|---|---|---|---|---|
| Claude | `claude-haiku-5-5` | 4 de 8 (planner, developer, reviewer, tester) | `done`, APPROVED + PASSED, iteração 1 | 1 arquivo, +18/−0 |
| Antigravity | `gemini-3.8-flash-low` (esforço `low` o tempo todo) | 4 de 8 | `done`, APPROVED + PASSED, iteração 1 | 1 arquivo, +85/−0 |

**Escopo do fechamento (limites expressos):**
- **O item 3 fechou SOB `--validation build-only`.** O modo `full` (com `dotnet test`) NÃO foi reexecutado em produção depois da falha da §15 (suíte completa com falhas em outros módulos); o comportamento `full` continua coberto só por testes com CLIs falsas.
- **A regra literal do A-2 só está validada por teste de conteúdo (pendência 40), não exercida em produção:** em `build-only` o Tester nem tentou `dotnet test` e não houve falha de outro módulo para ele avaliar o critério "atribuível".

**Validação do A-1 em produção:** os `settings.json` gerados no run (developer e tester da pista Claude) têm `dotnet test` = 0 ocorrências e `dotnet build` presente; 0 negações; o Tester registrou "dotnet test: não executado (negado nesta execução, conforme o handoff)". O A-3 também foi observado: o plano do Antigravity saiu com `migration: false` e sem locks.

**Concorrência (UTC, 11/11/2026; início → fim):**

| Pista | Papel | Início | Fim | Duração |
|---|---|---|---|---|
| claude | planner | 17:16:30.640 | 17:17:23.501 | 52,9 s |
| claude | developer | 17:17:24.822 | 17:19:56.460 | 151,6 s |
| claude | reviewer | 17:20:00.965 | 17:20:22.706 | 21,7 s |
| claude | tester | 17:20:23.474 | 17:21:10.941 | 47,5 s |
| antigravity | planner | 17:16:31.720 | 17:18:12.676 | 101,0 s |
| antigravity | developer | 17:18:14.146 | 17:20:16.158 | 122,0 s |
| antigravity | reviewer | 17:20:18.281 | 17:21:37.122 | 78,8 s |
| antigravity | tester | 17:21:39.051 | 17:22:35.003 | 56,0 s |

**Sobreposição total entre chamadas das duas pistas: 269,0 s.** 0 negações, 0 violações de escopo, 0 escaladas, 0 `repeated_failure`; safety patches 2 por pista. Guarda cruzada: 0 verificações na pista Claude (desligada, as duas pistas ocupadas, pendência 33) e 1 no Antigravity, com 0 diferenças.

**Build (operador, depois do run, `dotnet build <sln> --no-restore`):** as duas worktrees de backend com 0 erros e 12 avisos únicos (NU1701, NU1608, NU1902, pacotes de terceiros), exit 0.

**Varredura de pastas sem sufixo (best-effort):** só nas regras `deny` dos `*.settings.json` da pista Claude; stdout, reports, plano e eventos com 0 referências; na pista agy, 0 referências (inconclusiva por (28)). Pista oposta: só em listas de proibidas e `deny`.

**Defeitos e pendências novas:**
- **(39, baixa)** `plan_ready` registrou `arquivos: 7` para um plano com 1 arquivo: o parser dos arquivos previstos conta sub-itens da seção 3 (propriedades) como arquivos (família da 20). **Precisa ser corrigida ANTES da 18 (plano × diff), porque contamina a comparação.**
- **(40, média)** A regra literal do A-2 não foi exercida em produção (acima).
- (41, informativa) O acompanhamento por script que lê os eventos do disco funcionou; mitiga a 38.

**Qualidade (Flash):** conteúdo dos `<summary>` não revisado (o autor descartará as alterações); a revisão humana continua necessária.

## M10b2 (bloco B): execução de aceite real, validação full + plano × diff (13/11/2026)

**Resumo:** execução paralela real (uma tarefa de documentação XML por pista) terminou em `done` nas duas pistas, 0 negações, 0 violações de escopo, 0 escaladas, 0 `plan_diff_*`/`eol_mismatch`; build pós-execução 0 erros; só os dois arquivos alvo mudaram; as alterações foram descartadas só nesses dois arquivos depois de salvas em patch.

**B-0 (pendência 44):** 1 chamada real do Haiku com o `--settings` do Tester em modo full: `git status --porcelain`, `git diff --stat` e `git log --oneline -5` executados, 0 negações. **Validada** para as formas do handoff (a forma `diff --stat -- <arquivo>` segue negada por desenho).

**Concorrência (UTC, 13/11/2026; início → fim):**

| Pista | Papel | Início | Fim | Duração |
|---|---|---|---|---|
| claude | planner | 21:52:52.273 | 21:53:22.399 | 30,1 s |
| claude | developer | 21:53:22.722 | 22:00:37.478 | 434,7 s |
| claude | reviewer | 22:00:38.414 | 22:00:55.162 | 16,7 s |
| claude | tester | 22:00:55.525 | 22:03:36.585 | 161,0 s |
| antigravity | planner | 21:52:51.901 | 21:53:16.521 | 24,6 s |
| antigravity | developer | 21:53:16.859 | 21:57:49.349 | 272,5 s |
| antigravity | reviewer | 21:57:50.887 | 21:58:31.357 | 40,5 s |
| antigravity | tester | 21:58:31.653 | 21:59:04.737 | 33,1 s |

Sobreposição ≈ 370 s. Chamadas reais do dia: claude 5 (haiku), agy 4 (flash, esforço low); custo Claude US$ 0,061 no run + US$ 0,0095 no B-0.

**Validação full em produção:** o Tester Claude rodou `dotnet build` e `dotnet test`; 5 falhas em outros módulos; aplicou o critério literal "sem falha atribuível" e aprovou, com a ressalva de que a linha de base não foi rodada. **Pendência 40 validada.** Pendência 39 (contagem de arquivos do plano) confirmada corrigida: `plan_ready` com `arquivos: 1`.

**Pastas sem sufixo (best-effort):** 0 referências em saídas, relatórios e eventos das duas pistas; só nas regras `deny` e nas listas de pastas proibidas dos handoffs.

**Pendências novas:** (47, média) linha de base de falhas da suíte ausente no modo full (conclusão por inferência); (48, baixa) Developer Claude lento (434,7 s para +6 linhas), informativo.

## 17. Consolidação do aceite da Fase 1 (dados do M10b2 bloco B, pendências abertas e consumo total)

**17.1 Resultado do `dotnet test` do Tester Claude (modo full, M10b2 bloco B).** Projeto de testes menor: 191 aprovados, 0 com falha, 1 ignorado. Projeto de testes da camada de aplicação: 2525 aprovados, **5 com falha**, 8 ignorados. As 5 falhas estão em módulos sem relação com o arquivo alterado (período, exportação, importação, regras de internação e busca por datas); nenhuma cita o arquivo alterado nem a pasta dele. O Tester aplicou o critério literal "sem falhas novas atribuíveis aos arquivos alterados": conferiu por `git diff --stat` que o diff tinha só comentários XML (+6/−0, 1 arquivo), concluiu que as falhas não eram atribuíveis e aprovou (TEST STATUS: PASSED), registrando a ressalva de que NÃO rodou a linha de base sem a mudança (proibido: exigiria `stash`/`checkout`). A conclusão "pré-existente" é, portanto, inferência (pendência 47).

**17.2 Validação das pendências no bloco B.** 39 (contagem de arquivos do plano): `plan_ready.arquivos = 1` nas duas pistas, corrigida. 40 (regra literal do critério "atribuível"): exercida em produção com falhas de outros módulos, aprovada com a ressalva acima, validada. 44 (allow-list exata de `git diff`/`git log`): 1 chamada do Haiku com o `--settings` do Tester executou `status --porcelain`, `diff --stat` e `log --oneline -5` sem negação, e o run real teve 0 negações, validada para as formas do handoff (a forma `diff --stat -- <arquivo>` segue negada por desenho).

**17.3 Pendências novas do aceite.**
- **(47, média)** Sem linha de base de falhas da suíte no modo full. Causa: o Tester não pode usar `stash`/`checkout`, então "falha pré-existente" é inferida do diff. Risco: uma falha nova de outro módulo causada pela mudança poderia ser aceita. Recomendação: o orquestrador registrar, somente leitura, a linha de base de falhas por worktree antes do Developer.
- **(48, baixa, informativa)** Developer Claude (Haiku) levou 434,7 s para +6 linhas (Flash: 272,5 s para +85), com as duas pistas e o antivírus ativos. Sem erro nem reentrada.
- **(49, alta para PUBLICAR; sem efeito no uso privado)** O histórico git (26 commits à época) mantém o nome do projeto de origem em 12 commits (versões antigas de docs e exemplo) e os metadados de autoria usam nome e e-mail pessoais; a árvore atual está limpa. Reescrever o histórico exige `force`, que não foi autorizado. **Recomendação:** ao publicar, criar um repositório NOVO a partir de um snapshot da árvore (um único commit inicial, autoria `noreply`), mantendo este repositório privado como arquivo; não reescrever o histórico atual.

**17.4 Pendências abertas ao final da Fase 1.**

| # | Severidade | Resumo |
|---|---|---|
| 49 | alta (só para publicar) | histórico git expõe nome do projeto de origem e autoria pessoal |
| 23 | média | `agy` sem allow-list/hardening efetivo (comandos e `build-only` são só recomendação) |
| 28 | média | varredura de caminhos na saída do `agy` inconclusiva (sem rastro de ferramentas) |
| 47 | média | sem linha de base de falhas da suíte no modo full |
| 5 | baixa | padrão de erro de cota do `agy` provisório (mensagem real nunca capturada) |
| 9 | baixa | rever o override de `minimatch` quando o lint atualizar (só desenvolvimento) |
| 33 | baixa | guarda cruzada desligada com as duas pistas ocupadas (mitigada pelo plano × diff por pista) |
| 42 | baixa | carga do loop de intermitência não reproduz a de um build completo de front-end |
| 45 | baixa | EOL cego a linhas "inalteradas" para o git com `core.autocrlf` ligado |
| 46 | baixa | `prune` não limpa `safety/` de tarefas `blocked`/`needs_user` |
| 48 | baixa (informativa) | Developer Claude lento no bloco B |

As demais pendências numeradas (1–4, 6–8, 10–22, 24–27, 29–32, 34–41, 43, 44) estão fechadas, validadas ou são informativas (ver `CHANGELOG-impl.md`).

**17.5 Chamadas reais de toda a Fase 1 (cota real), por ferramenta.** Reconstruído das seções deste arquivo e dos `task.json` dos runs; a chamada interrompida do §14 conta (o contador grava antes da chamada).

| Etapa | Claude | Antigravity |
|---|---|---|
| M0 sondagem (§1–§2; +1 caso de auth sem consumo) | 11 | 10 |
| M3 smoke (§8: isolamento e `--model`/`--effort`) | 2 | 2 |
| M4 calibração do classificador (§9) + ponto (b) do isolamento | 1 | 10 |
| M6 hardening e modo plan (§10) | 4 | 2 |
| M7b execução real do pipeline (§11) | 9 | 0 |
| Validação da allow-list (§12) | 3 | 0 |
| M7c execução real do `agy` (§13; 2 do pré-teste + 4 do run) | 0 | 6 |
| Execução paralela (§14) | 8 | 4 |
| M10a bloco B (§15) | 6 | 4 |
| M10a-2 bloco B (§16) | 4 | 4 |
| M10b2 B-0 (validação da 44) | 1 | 0 |
| M10b2 B-3 (execução de aceite) | 4 | 4 |
| **Total da Fase 1** | **53** | **46** |

Total geral: **99 chamadas reais**. Modelos do Claude: Haiku em todas as execuções de pipeline e validações; Sonnet em 2 chamadas de sondagem/isolamento; **Opus em 1 chamada (caso C03c da sondagem M0, antes de a regra "nada de Opus" valer)**; nenhuma chamada de Opus depois. Antigravity: `gemini-3.8-flash` (esforço low) no pipeline e no classificador, mais alguns IDs de modelo testados na sondagem (§1–§2). O Antigravity não informa custo em USD; o custo de lista do Claude nos runs reais foi da ordem de centavos por run (ex.: US$ 0,061 no bloco B).
