# CHANGELOG da implementação

## M0 — Sondagem das CLIs (2026-11-09) — ENCERRADO

**Feito**
- Ajuda e versões capturadas sem custo: `docs/probe-results/m0-help/`.
- `scripts/probe.mjs` (Node puro): roda cada caso com timeout e mata a árvore de processos; `--dry-run` e `--yes` (exige confirmação para cota real).
- Execução principal: 21 chamadas com cota real + 1 caso de auth sem cota. Resultados brutos em `docs/probe-results/2026-11-09-1438/` (fora do git).
- Testes extras: 3 chamadas (`docs/probe-results/extra-m0/`, fora do git): IDs completos do Claude em `plan` e `acceptEdits`, e controle de leitura sem `deny`.
- Resumo por incógnita (U1–U12) em `docs/probe-results/RESUMO.md`.
- Fixtures reais, anonimizadas, em `test/fixtures/{claude,agy}/`.
- `docs/02-contratos-e-config.md`, `docs/01-arquitetura.md` (§6) e `docs/03-plano-fase-1.md` (aceite do M3) corrigidos.

**Decisões**
- Prompt do `agy`: argv (stdin não funciona com `-p -`).
- Hardening do `agy`: sem efeito comprovado (`--sandbox` não bloqueia leitura). Scope guard obrigatório para todo papel no `agy`.
- Claude: IDs completos de modelo (o alias `haiku` resolve para Sonnet em `plan`).
- Claude: `--permission-prompts none` em todas as chamadas.
- `agy`: IDs e variantes de esforço da listagem `agy models`. Esforço é campo separado na escada (`effort`, `maxEffort`). Pontos de partida: Flash `low` (classificador e tier 1), Argon `medium` (tier 3), Sonnet agy `medium` (tier 4). `high` é o degrau de escalada antes de subir de tier.
- M3 (aceite): chamadas com `--model` explícito e configuração/plugins do usuário isolados (`--safe-mode` ou `--setting-sources`, conforme teste).

**Divergências do plano**
- `claude`: `--max-turns` não existe na 2.1.319 (removido do contrato).
- `claude`: alias `haiku` não é confiável entre modos.
- `agy`: texto final em `response`; sem custo em USD; erro de timeout por exit 3 + `AGY_ERROR:` no stderr.
- `agy`: stdin não é lido com `-p -`.
- `agy --sandbox`: não bloqueia leitura de pasta proibida.
- `claude` (hardening): não comprovado. A negação ocorreu também sem `deny`; o confinamento padrão ao cwd é o que negou.

**Pendências do M0 — onde ficam**

| Pendência | Destino | Critério |
|-----------|---------|----------|
| 1. `--model <base> --effort <nível>` não testado | **M3** (aceite) | Confirmar equivalência com o ID completo da listagem |
| 3. Isolamento de config/plugins do usuário (`--safe-mode` / `--setting-sources`) | **M3** (aceite) | Chamadas com `--model` explícito, sem depender de configuração global |
| 2. Efeito do `deny` do Claude não comprovado | **M6** | Teste com `--add-dir` na pasta proibida, isolando o `deny` |
| 4. `--mode plan` do `agy` impede escrita? | **M6** | Teste de escrita sob `--mode plan`; o Reviewer depende disso |
| 5. Erro de cota real do `agy` (`TODO(quota-real)`) | **M9** | Fixture real quando ocorrer; até lá, simulado |

**Anonimização antes do primeiro commit**
- Sanitizador one-off (fora do repositório) aplicado em `docs/probe-results/` e `test/fixtures/`:
  UUIDs de sessão e conversa trocados por IDs fictícios; caminhos do usuário e da pasta de scratch trocados por `<usuario>` e `<SCRATCH>`;
  eventos `system` do stream-json reduzidos a tipo/subtipo (continham plugins, conectores e caminhos da conta); `credential_expires_at` e `request_id` removidos.
- Nomes de plugins de terceiros trocados por "plugins de terceiros" nos docs.
- Nome e nível de experiência do autor generalizados para "o autor" em `docs/00`.
- `.gitignore`: saídas brutas das sondagens fora do git; `RESUMO.md` e `test/fixtures/` versionados.

**Fechamento:** M0 encerrado.

## M1 — Esqueleto do projeto (concluído)

- `package.json` (ESM, `engines.node >= 22.12`), `tsconfig.json` (estrito, `noEmit` para typecheck) e `tsconfig.build.json` (gera `dist/`), `vitest.config.ts`, `eslint.config.js`, `.editorconfig`.
- Scripts: `build`, `test`, `lint`, `typecheck`, `dev`.
- Dependências de produção: `commander`, `picocolors`, `zod` (4.x). Não adicionadas: `execa` (o spawn do M3 usa `child_process`) e `tree-kill` (o kill de árvore no Windows é `taskkill /T /F`).
- `bin/orchestra.js` → `dist/cli/index.js`.
- CLI: `src/cli/program.ts` monta os 10 comandos (`init`, `doctor`, `probe`, `classify`, `run`, `queue` com 5 subcomandos, `status`, `logs`, `lane` com 2, `resume`) como stubs que informam o marco e saem com código 1.
- Testes: `test/unit/cli.test.ts` (3 testes: lista de comandos, subcomandos, comportamento do stub).

**Decisões do M1**
- Ajuda em português (`-h, --help`, `-v, --version`, `help [comando]`).
- Lint com `typescript-eslint` recomendado e `globals` para os `.mjs`.
- **Node 22.12 como piso (divergência da D3, que dizia ≥ 20):** o `vitest` 5 exige `^22.12 || ^24 || >=26`. Atualizados `package.json` e a D3 em `docs/00`. O `docs/README` não menciona versão, então não precisou de ajuste.
- `npm audit`: `zod` 3.x tinha vulnerabilidade *high* (DoS por memória); adotado `zod` 4.6.7 (sem código dependente ainda). `vitest` 3.x tinha vulnerabilidade *critical* via `tinypool` (só dev); adotado `vitest` 5.1.0. Resultado: **0 vulnerabilidades**.

**Verificação**
- `npm run typecheck`, `npm run build`, `npm test` (3/3), `npm run lint`: verdes.
- `node bin/orchestra.js --help` lista os comandos; `status` sai com código 1 e mensagem do marco M5.

## Pendências gerais (publicação)

- **O repositório deve ser criado como PRIVADO.** Antes de qualquer publicação (público ou compartilhado), remover ou generalizar `examples/monorepo-dotnet-angular/` (criado no M2) e as referências ao produto projeto de referência em `docs/00` (ex.: nomes de repos e o contexto do workspace). O núcleo é genérico (D4); só os exemplos e o contexto do autor são específicos.

## M2 — Config e validação (concluído)

**Feito**
- `config/defaults.json` (núcleo): escada de 6 degraus com `effort`/`maxEffort`, classificador, pisos, pipeline, timeouts, quota e retries (02 §2 atualizado).
- `src/config/schema.ts` (zod 4, estrito): schemas de defaults e do `orchestra.config.json`. Seções do workspace podem sobrescrever parcialmente os defaults.
- `src/config/semantic.ts`: regras de 02 §3 que o zod não expressa, e as de 01 §6:
  - `root` absoluto; `stateDir` e `agentCwd` dentro de root; `stateDir` não pode estar dentro de repo gerenciado (nada escrito dentro dos repos).
  - Escada com exatamente um degrau por tier (1 a 6); `maxEffort` não menor que `effort`.
  - Cada repo tem `shared` e as duas worktrees; caminhos dentro de root; sem caminhos repetidos.
  - Sufixo da pista: a worktree do Claude precisa de um segmento `-claude` e não pode conter `-antigravity`, e vice-versa. O checkout compartilhado não pode ter sufixo.
  - `schemaRepos` só aponta para repos existentes.
- `src/config/load.ts`: `resolveConfig` (função pura, para testes), `loadConfig` (lê disco, aceita BOM) e merge: a `ladder` do workspace substitui a inteira; as demais seções são mescladas campo a campo.
- `orchestra init`: cria um `orchestra.config.json` de exemplo genérico, valida antes de gravar e nunca sobrescreve.
- `orchestra doctor` (somente leitura): binários (`--version` sem shell, com resolução de `.exe`/`.cmd`), raiz, stateDir, checkout compartilhado (apenas existência), worktrees (existência, `rev-parse` e `status --porcelain`). Saídas: 0 ok, 1 config inválida, 2 problemas no ambiente.
- `src/git/git.ts`: lista branca estática de subcomandos git, só leitura, com vetor de argumentos exato. `GIT_OPTIONAL_LOCKS=0` impede que `status` grave locks.
- `examples/monorepo-dotnet-angular/orchestra.config.json`: validado por teste (sem tocar nos repos reais).
- Testes: 60 no total (57 novos), incluindo a integração do doctor com repositórios git descartáveis em tmp.

**Decisões**
- **Doctor e D7 (estrito):** pastas compartilhadas (sem sufixo) não recebem nenhuma chamada git nem leitura; só se verifica a existência. Worktrees de pista são lidas com git somente-leitura.
- **Aceite do M2 "doctor roda contra o workspace real" não executado.** A regra do projeto diz para não tocar nos repos reais fora do M7/DoD. Para a checagem real, só `rev-parse` e `status` nas worktrees de pista, e só com sua autorização. Testado em workspace descartável.
- **`$schema` aceito e ignorado** (o `schema.json` ainda não existe).
- **Erros de schema aparecem antes das regras semânticas** (duas passadas). Por isso, uma correção pode revelar novos erros em outra passada.
- **Campos `effort`/`maxEffort` aceitam `null`** (o Claude fica fora da escada de esforço nesta fase).
- **Sem `execa`:** `child_process` com `execFile` e sem shell, em `providers/bin.ts`, `core/doctor.ts` e `git/git.ts`.

**Divergências do plano**
- `docs/02` §3: além das regras listadas, valido sufixo de pista e `stateDir` fora dos repos (D8 e 01 §6 exigem).
- Shims `.cmd` são detectados e marcados como aviso no doctor; a execução via `cmd.exe` fica para o M3 (U11).

**Pendências**
- **Autorização para o doctor no workspace real** (aceite do M2): somente leitura nas worktrees de pista. Sem ela, o aceite fica aberto.
- Commit do M2: aguardando autorização.
- Dos pendentes do M0, continuam: 1 e 3 no M3; 2 e 4 no M6; 5 no M9.
- Publicação (ver seção anterior): `examples/monorepo-dotnet-angular/` precisa ser removido ou generalizado antes de publicar.

**Doctor no projeto de referência (somente leitura, autorizado)**
- Rodado com `orchestra doctor --workspace examples/monorepo-dotnet-angular` (config de exemplo; nenhum arquivo criado no workspace).
- Chamadas feitas: `--version` das CLIs, `git rev-parse --is-inside-work-tree` e `git status --porcelain` nas 8 worktrees de pista (`-claude` e `-antigravity` de backend, front, paciente e worker). Nenhuma chamada `claude -p` ou `agy -p`.
- Resultado: 0 erros. Todas as worktrees existem e estão limpas. Binários: claude 2.1.319, agy 1.5.3, ambos `.exe` (sem shim).
- Pastas sem sufixo: só existência verificada (D7); nenhuma leitura git.
- Único aviso: `.orchestra/` ainda não existe (esperado; será criado na primeira execução).

## M3 — Processo e providers (concluído, não commitado)

**Feito**
- `src/providers/process.ts`: spawn sem shell, stdin, timeout duro com árvore morta (`taskkill /T /F` no Windows; grupo de processos em POSIX), cancelamento por `AbortSignal`, arquivamento bruto de stdout/stderr em `rawDir`.
- Shims `.cmd` (U11): `buildCommand` passa por `cmd.exe /d /s /c` com argumentos citados. Antes de executar, recusa argumentos com caracteres que o cmd interpreta (`" % ! ^ & | < >`), com erro `bad-input` explicando o motivo.
- `src/providers/claude.ts`: `argsClaude` (prompt por stdin; `--model` explícito; `--permission-mode`; `--output-format json`; `--permission-prompts none`; isolamento), `ambienteClaude` (remove `ANTHROPIC_API_KEY`), `parseClaudeJson`, `classificarErroClaude` (auth, rate-limit, overloaded, timeout, bad-output, unknown).
- `src/providers/agy.ts`: `argsAgy` (prompt por argv, com limite de 30 000 caracteres; `--mode`; `--print-timeout` abaixo do nosso timeout), `idModeloAgy` (esforço vira sufixo do ID, validado no M0), schema gravado em arquivo e passado por caminho (evita aspas em argv e funciona com shim), `classificarErroAgy` (timeout, auth, quota provisória, bad-output).
- `src/providers/result.ts`: construção comum de `RunResult`. Cancelamento vira `unknown` com a mensagem "cancelada", não `bad-output`.
- Fakes em `test/fake-cli/` (`fake-claude.mjs`, `fake-agy.mjs`) com formatos do M0 e cenários: ok, eco de stdin/args, schema, auth, rate-limit, timeout, quota (provisória), malformado, hang (com processo-neto).
- Testes: 98 no total, incluindo integração com as CLIs falsas (sucesso, timeout com árvore morta, cancelamento, cota, auth, malformado, binário ausente, shim) e unidade com as fixtures reais do M0.
- `scripts/smoke.mjs` (`npm run smoke`): opt-in; sem `ORCH_SMOKE=1` não faz nada. **Não executado.**

**Critérios do M3 que ficaram pendentes de chamada real (aguardam autorização de cota)**
- **Pendência 3 (isolamento de config/plugins):** a escolha `--setting-sources project,local` foi por análise. O experimento `npm run smoke -- isolamento` faz 2 chamadas `claude` (com e sem isolamento) e compara os hooks de `SessionStart` e o modelo padrão. Só então fica confirmado (ou se troca por outra opção).
- **Pendência 1 (`--model` + `--effort`):** o código usa o ID completo (`gemini-3.8-flash-low`). O experimento `npm run smoke -- effort` faz 2 chamadas `agy`. **Limitação:** a saída do `agy` não informa o modelo usado; o experimento só prova aceitação e forma da resposta, não a equivalência exata.

**Divergências do plano**
- Schema do Claude por argv: falha com shim `.cmd` (`bad-input`). Com `.exe` (o caso real aqui), funciona. Documentado como limite de U11. Schema do agy passou a ir por arquivo, sem o problema.
- Prompt do agy por argv: o shim `.cmd` recusa prompts com aspas ou `%`. O caso real (`agy.exe`) não tem esse limite. O plano B (prompt por arquivo) continua pendente para o caso de só haver shim.

**Pendências**
- **Resultado do smoke (4 chamadas reais, autorizadas; detalhes anonimizados em `docs/probe-results/RESUMO.md` §8):**
  - Pendência 3 (isolamento do Claude): `--setting-sources project,local` **mantido**. Contexto total ~40% menor (~38,8 mil → ~23,4 mil tokens); o `CLAUDE.md` do workspace continua carregado (resposta com código sintético nas duas condições). Modelo pedido usado. **Limitação:** o modelo pedido (Haiku) é igual ao global, então não discrimina o global; fica em aberto para o M6 ou para uma chamada extra com outro modelo.
  - Pendência 1 (`--model` + `--effort` no agy): **aceito e mesma forma**, sem conclusão de equivalência (o agy não informa o modelo usado).
- Scripts de smoke corrigidos durante a execução: prompt agora vai ao stdin do processo (`execFile` ignora `input`). As duas tentativas que falharam antes disso não chegaram à API.
- Pendência 2 (efeito do `deny`) e pendência 4 (`--mode plan` do agy): M6, sem mudança.
- Pendências 2 e 4: M6. Pendência 5: M9 (`TODO(quota-real)`; o padrão de cota do agy é provisório e aparece nos fakes).
- Plano B do prompt do agy por arquivo (baixa prioridade): só importa se a máquina tiver apenas shim `.cmd` do agy. Hoje o `agy.exe` é usado.
- Commit do M3: autorizado e feito (ver histórico).

## Smoke do M3 (registrado; resultados anonimizados em `docs/probe-results/RESUMO.md` §8)

- Pendência 3 (isolamento do Claude): `--setting-sources project,local` **mantido**. Contexto total ~40% menor (~38,8 mil → ~23,4 mil tokens), `CLAUDE.md` do workspace continua carregado. Limitação de (b): o modelo pedido (Haiku) é igual ao global, então não discrimina. **Resolvido na calibração do M4** (pedido Sonnet explícito: só Sonnet no `modelUsage`).
- Pendência 1 (`--model` + `--effort` no agy): **aceito e mesma forma**. Equivalência não concluída.
- Brutos em `docs/probe-results/m3-smoke/` (ignorados pelo git).

## M4 — Classificador e roteador (concluído)

**Feito**
- `src/core/router.ts`: `resolverRota(tier)` (provider, modelo, esforço, pista = ferramenta, D5/D6); `rotaDeFallback` (tier 4 → Claude Sonnet, pista claude); `proximoDegrau` (D13: sobe o esforço até `maxEffort` e só depois troca de tier, sempre na mesma ferramenta).
- `src/core/classifier.ts`: schema da 02 §5 (zod estrito); prompt sem leitura de arquivos, cwd neutro dentro do `stateDir`; **`--tier` pula a chamada** e não aplica pisos (01 §4); validação; **1 reprompt** só para formato inválido (`bad-output` ou JSON que falha no schema); demais erros (auth, quota, timeout...) vão direto ao fallback; fallback = `routing.defaultTier` (4). Pisos aplicados pelo código (máximo entre o tier e cada piso), com registro do que foi aplicado; repos desconhecidos são descartados e registrados; duplicados removidos.
- `src/providers/index.ts`: `criarProviders(cfg)`.
- `orchestra classify <descricao> [--tier n] [--workspace dir]`: imprime o JSON; `--tier` inválido sai com 1; fallback imprime aviso no stderr.
- `test/fixtures/classifier-samples.json`: 10 tarefas de exemplo com `tierEsperado` como **rascunho** do autor.
- Testes: 127 no total. Unidade: pisos (tabela), caminhos do classificador (forçado, modelo, reprompt, fallback, auth, bad-output, JSON em texto, cwd neutro), roteamento e escalada (tabelas). Integração: classificador com o provider real do agy e a CLI falsa.

**Decisões**
- Régua de tiers no prompt é **provisória** (02 §5); ajustar com as amostras.
- Fallback não reprompta em erro de execução: reprompt só quando a resposta chegou e não obedeceu ao formato.
- Esforço só existe no agy nesta fase; `effort` no Claude é recusado com erro (`bad-input`) em vez de ignorado.

**Descoberta importante (reforça a prioridade do plano B)**
- O prompt do classificador é multilinha. Com **shim `.cmd` apenas**, o `cmd.exe` não aceita quebra de linha em argv: o agy **não consegue rodar o pipeline** nesse cenário. Testado (`providers.test.ts`). O prompt por arquivo deixa de ser "baixa prioridade" para ambientes só-shim; continua baixa prioridade enquanto `agy.exe` existir (é o caso atual).

**Calibração com o Flash real (fecha o M4; autorizada; detalhes em `docs/probe-results/RESUMO.md` §9)**
- Uma rodada, 10 chamadas reais, 0 reprompts. Régua **não** ajustada (critérios atingidos).
- Respostas válidas pelo schema: 10/10. Dentro de ±1 do tier esperado: 9/10. `needsSchemaChange` esperado acertado: 1/1. Critérios da Parte A: todos atingidos.
- Fora da tolerância: tarefa 6 (refatoração), obteve tier 3 contra 5 esperado.
- Observações para o M7: tarefa 7 teve **falso positivo** de `needsSchemaChange` (não mudou o tier final, mas poderia elevá-lo); tarefa 3 escolheu o repo errado (`front` em vez de `paciente`). Tarefas 4 e 8 subestimadas em 1 tier.
- Classes esperadas são rascunho do autor (indicativo, não verdade absoluta).
- **Ponto (b) do isolamento: confirmado.** Com `--model claude-sonnet-5-5` explícito e isolamento, o `modelUsage` mostrou só Sonnet, sem Haiku. Isso separa o pedido do global.

**Pendências**
- Pendências 2 e 4: M6. Pendência 5: M9 (quota real; padrão provisório nos fakes).
- Pendência 1 e 3: registradas no smoke (acima). Ponto (b) do isolamento em aberto.
- Commit do M4: aguardando autorização.

## M5 — Estado, eventos e pistas (concluído)

**Feito**
- `src/core/state.ts`: escrita atômica (temporário + rename), `events.jsonl` append-only (linha incompleta é ignorada na leitura), criar/atualizar/listar tarefas, id no formato AAAAMMDD-HHmm-xxxx.
- `src/core/locks.ts`: lock exclusivo (`wx`) com pid, taskId, since e ttl. Órfão = dono morto **ou** TTL vencido; órfão é removido e substituído. Não bloqueia: devolve o dono.
- `src/core/lanes.ts`: `lanes.json` (busy/idle/cooldown). `ocuparPista` recusa pista ocupada, em cooldown ou com worktree suja/inacessível (D10), usando só `git status --porcelain` (somente leitura). A atualização do lanes.json é feita sob o lock `lanes`. `liberarPista` altera **só** o lanes.json.
- `src/core/recovery.ts`: tarefa em estado ativo cujo processo morreu (ou sem pid) vira `needs_user` com motivo `interrupted`, evento `recovered_interrupted`. A pista **não** é liberada sozinha: fica ocupada até `orchestra lane release`.
- `src/core/visao.ts` (textos em português): `status`, `lane status` (com situação de cada worktree), alerta de tarefa interrompida.
- Comandos: `orchestra status [id] [--json]`, `orchestra lane status [pista]`, `orchestra lane release <pista>`, `orchestra logs <id> [--follow] [--raw]`. `status` recupera órfãos antes de mostrar.
- Testes: 154 no total. Escrita atômica e eventos (inclusive linha cortada), tarefas, locks (disputa entre **dois processos reais** — exatamente um adquire —, órfão por pid morto, órfão por TTL, lock vivo não é órfão), pistas (suja não aceita, liberar não toca na worktree), recuperação após crash simulado (interrompida; pista ocupada até release; depois aceita nova tarefa), comandos em workspace temporário.

**Verificado manualmente**
- `status`, `lane status`, `lane release` pelo binário em workspace temporário, com mensagens em português.
- `logs --follow` sai ao atingir estado final. **Não testado** o acompanhamento de tarefa ainda ativa (laço de espera), só o caminho final.

**Decisões**
- Locks são arquivos em `<stateDir>/locks/`; o lock do lanes.json é o nome `lanes`.
- Recuperação roda em `status` e em `lane status`, por ser idempotente (só mexe em tarefa cujo processo morreu).
- Lock corrompido é tratado como órfão (remove e recria). Risco residual: uma leitura concorrente no instante da escrita pode ver o arquivo vazio; mitigado por escrita curta e pelo lock do lanes.json. Anotado para revisão no M8.

**Dependências**
- `npm audit` apontou 7 vulnerabilidades moderadas (minimatch, ReDoS), na cadeia do `@typescript-eslint/typescript-estree`, só de desenvolvimento. Corrigido com `overrides` restrito a esse pacote (`minimatch@11.0.1`). Sem override global, porque o eslint usa minimatch 3. **Auditoria: 0 vulnerabilidades.**

**Pendências**
- Pendências 2 e 4: M6. Pendência 5: M9.
- Acompanhamento de tarefa ativa (`logs --follow`): verificar no M7, quando houver tarefas em execução de verdade.

## M6 — Handoff, parsers e scope guard (concluído)

**Feito**
- `src/core/rotulos.ts`: rótulos exatos dos relatórios e linhas de status, extraídos das regras do workspace (só os rótulos, nenhum texto copiado).
- `src/core/parsers.ts`: linha de status (fora de código, maiúsculas exatas, última ocorrência; valores conflitantes = ambíguo); findings `[Fn][SEV]`; APPROVED com BLOCKER/MAJOR = inconsistência; blocos de relatório; campos do DEV REPORT (arquivos e migration); plano por numeração configurável e tolerante (`planSections`, em defaults e schema).
- `src/core/handoff.ts`: template da 02 §6, pastas permitidas e proibidas, Autorizações, saída exigida por papel. Orçamento de 24 mil caracteres (argv do agy): plano e relatórios recentes nunca são cortados; antigos viram uma linha de resumo; se o obrigatório estourar, erro `HandoffGrandeDemais`. Grava `iter-NN/handoff-<papel>.md` no estado.
- `src/core/scope-guard.ts` e `git/git.ts`: snapshot (status com arquivos não rastreados + HEAD + hash do conteúdo); violações `commit`, `somente_leitura_editou` (Reviewer/Planner), `tester_producao` (testPathGlobs), `pasta_sem_sufixo_sem_autorizacao`. Varredura de stream-json por caminhos proibidos (best-effort, U9).
- `src/providers/hardening.ts` e `claude.ts`: `--settings` gerado por run com regras `deny` (Read/Edit/Write); `--disallowedTools` por papel (Reviewer e Planner sem escrita).
- Testes: 203 no total (parsers com casos da aceitação; orçamento do handoff; globs; hardening; scope guard em repos git temporários).
- `scripts/experimento-m6.mjs`: experimentos reais (opt-in, `ORCH_SMOKE=1`).

**Pendências 2 e 4 (resultados reais, 6 chamadas, detalhes em RESUMO §10 e docs/01 §6)**
- **Pendência 2:** o `deny` **bloqueia** a leitura quando o caminho segue a forma `//c/caminho/**`. Com `//C:/...` a regra é aceita, mas não tem efeito. Controle (a) × (b2), mesmo cwd: só o deny muda o resultado.
- **Pendência 4:** `--mode plan` do **agy não impede escrita** (criou arquivo). O Reviewer e o Planner do agy não são somente leitura de fato: o scope guard é a única barreira.
- Escrita no Claude (plan + ferramentas negadas) foi bloqueada, mas o teste não separa os dois mecanismos.
- Limite: a forma de caminho do Windows veio de um resumo da documentação; validada só neste caso.

**Decisões**
- Scope guard não lê pastas sem sufixo sem autorização (D7 estrito): elas só entram no monitoramento se `monitorarNaoAutorizadas` for true, o que fica desligado por padrão. A proteção delas é preventiva (prompt e deny).
- Planner tratado como somente leitura, como o Reviewer.
- Parsers: linha de status com valores conflitantes é ambígua, não "a última vence". Minúsculas não contam.

**Pendências registradas**
- (5) Quota real do agy (`TODO(quota-real)`): M9.
- (6) O M7 deve decidir o lock de migrations pelo **PLANO** (seção de migrations), não só pelo `needsSchemaChange` da classificação: houve falso positivo na calibração. E respeitar `--repos` do usuário como sobrescrita: a classificação errou o repo em 1 de 10.
- (7) `logs --follow` para tarefa ativa: M7.
- (8) Revisar a leitura concorrente do lock: M8.
- (9) Rever o override do minimatch quando o @typescript-eslint atualizar.
- Prompt do agy por arquivo (plano B): continua de baixa prioridade, mas é **obrigatório** em ambiente só com shim `.cmd` (prompt multilinha não passa no cmd.exe). Orçamento de 24 mil caracteres já está implementado; o plano B não.

**Próximo:** M7 (pipeline). Não iniciado: depende de confirmação de plano e autorização antes de execução real.

## M7a — Motor do pipeline, só com CLIs falsas (concluído)

Zero chamadas reais a `claude -p` / `agy -p`. O M7b (primeira execução real supervisionada) **não** foi iniciado.

**Feito**
- `core/pipeline.ts`: máquina de estados Planner → Developer → Reviewer → Tester com `maxIterations`, reprompt de formato (1x, `retries.badOutput`), reinício no Reviewer após mudança de código de produção, escalada na mesma ferramenta (esforço, depois tier), fallback de cota do tier 4, retentativas de `overloaded`/`timeout`/`bad-output`, persistência a cada transição (`stage`/`iteration` em `task.json` são a próxima etapa) e cancelamento por `AbortSignal` (`needs_user: interrupted`).
- `core/run.ts`: `orchestra run` (`--tier`, `--authorize`, `--repos`, `--dry-run`, `--wait`) e `orchestra resume <id> [--wait]`. Opções inválidas = erro de uso (exit 1). Saída: 0 `done`; 2 `blocked`/`needs_user`/estacionada; 3 `failed`.
- `core/summary.ts`: `summary.md` ao fim de qualquer execução (situação, rota final, `git diff --stat HEAD` e arquivos novos por repo, migrations dos DEV REPORTs, pendências, avisos de fallback/escalada/violação, relatórios finais, uso).
- Locks de migration pelo PLANO: `planoIndicaMigration` (seção `impactoBd`) + `migrations:<repo>` para os repos da tarefa que estão em `schemaRepos`. Adquiridos após o Planner; tomados ⇒ `waiting_lock` (estacionada, ou espera com `--wait`). Corrigido um bug latente: o nome do lock com `:` criaria um fluxo alternativo do NTFS no Windows; o arquivo agora é `migrations_app.lock` (`nomeArquivoLock`).
- Patch de segurança (`core/safety-patch.ts`): antes de CADA chamada de Planner/Reviewer (nas duas pistas) grava em `runs/<id>/safety/<iter-papel-seq>/` o `git diff --binary HEAD`, cópia dos não rastreados de até 1 MiB (teto total 32 MiB), lista dos grandes, `manifest.json` e `RESTAURAR.md` (passos manuais). Falha ao salvar ⇒ a chamada não é feita (`needs_user: safety_patch_failed`). Violação ⇒ `needs_user: scope_violation` com o caminho do patch no evento, na mensagem final e no `summary.md`; nada é desfeito.
- Hardening do Claude: `caminhoParaRegra` normaliza barras, `.`/`..`, barra final e caixa da unidade para `//c/caminho` (nunca `//C:/`); caminho relativo é erro. Papéis somente leitura levam `--permission-mode plan` E `--disallowedTools` juntos; todos levam `--settings` com `deny` do sufixo oposto e dos checkouts sem sufixo não autorizados. Defesa em profundidade: a barreira real é o scope guard.
- `orchestra logs --follow`: lógica extraída para `core/logs.ts` (`acompanharLogs`); acompanha tarefa ativa, não perde o evento final, termina em estado final ou estacionado e responde a Ctrl+C. `--raw` agora lê `iter-NN/raw/`.
- Git somente leitura (lista branca de vetores exatos), novos: `diff --stat HEAD`, `diff --binary HEAD`, `ls-files --others --exclude-standard -z`; `gitReadonlyBuffer` devolve bytes (o patch binário não pode passar por UTF-8).
- Handoff: `iterRecentes` (rótulo da iteração de cada relatório; o Reviewer lê o DEV REPORT da própria iteração), `repos` (só as worktrees dos repos da tarefa em "Pastas permitidas"), `correcao` (reprompt) e sufixo do arquivo de reprompt.
- CLIs falsas por roteiro: `ORCH_FAKE_SCRIPT` (JSON por papel; a N-ésima chamada usa o N-ésimo passo; texto, estrutura, escritas de arquivo, erros `quota`/`rate-limit`/`auth`/`overloaded`/`malformado`/`exit`, atraso) com registro de chamadas (`.calls.jsonl`) para os testes conferirem modelo, modo e hardening. `ORCH_FAKE_SCENARIO` continua valendo para os testes do M3.
- Testes: 301 no total (98 novos). Pipeline de ponta a ponta (`test/integration/pipeline.test.ts`, 38 cenários), patch de segurança, `logs --follow`, CLI e unidades (`m7-units`). A suíte leva ~95 s (cada chamada falsa é um processo node); o arquivo do pipeline define timeout de 90 s por teste.

**Critérios de aceite (todos com CLIs falsas)**
(a) aprovado de primeira · (b) rejeita 2x e aprova · (c) Tester falha por produção, volta ao Developer, reinicia no Reviewer (e o caso inverso, só teste: Reviewer pulado) · (d) 5 iterações = `blocked: max_iterations` · (e) violação de escopo = `needs_user: scope_violation` com patch salvo e caminho informado (pistas claude e antigravity; Planner, Reviewer e Tester) · (f) cota no tier 4 = Claude Sonnet com o plano reaproveitado (e pista do Claude ocupada = `waiting_lane`, depois `resume`) · (g) `--authorize` só no handoff da tarefa e fora do `deny` · (h) escalada de esforço e de tier na mesma ferramenta (agy 3→high→4; claude 2→5→6; topo da escada) · (i) `resume` do estágio salvo (por Ctrl+C e por processo morto) · (j) `--dry-run` sem nenhuma chamada (providers que lançam erro se chamados) · (k) `--repos` sobrescreve a classificação · (l) lock pelo plano, não pela classificação, e `waiting_lock` · (m) `logs --follow`.
`npm run typecheck`, `lint`, `build`, `test` verdes; `npm audit`: 0 vulnerabilidades. Nada foi escrito dentro de repositório gerenciado (os testes conferem o `git status` das worktrees e do checkout compartilhado).

**Decisões e desvios (para revisão)**
- **Dry-run não chama o classificador** (é uma chamada de `agy`). Usa `--tier` ou `routing.defaultTier` e registra isso. A doc dizia só "classifica e roteia sem executar".
- **Só `done` libera a pista.** `blocked`/`needs_user`/`failed` a mantêm com a tarefa (o trabalho está na worktree; o D10 já impediria outra tarefa). `resume` reaproveita a pista; `lane release` a libera.
- **Tarefa estacionada** (`waiting_lane`/`waiting_lock` com pid nulo) não é tratada como interrompida pela recuperação do M5 e encerra o `logs --follow`. Novo estado `waiting_lock`.
- **Reviewer pulado** só quando a aprovação anterior vale e o Developer não mudou produção (a regra "reinicia no Reviewer" da doc, lida nos dois sentidos).
- **Escalada**: depois que a iteração `n ≥ escalateAfterIteration` falha, cada iteração seguinte sobe um degrau (esforço, depois tier). Depois de um fallback, degraus idênticos ao modelo atual são pulados (o tier 5 é o mesmo Sonnet).
- **Fallback**: reinicia no Developer; a numeração de iterações continua (o limite de 5 vale para a tarefa toda) e os relatórios anteriores não entram nos handoffs (`baseRelatorios`). A worktree do Antigravity fica intocada e a pista antigravity é liberada no `lanes.json` (a worktree continua suja, e o D10 a recusa até o usuário limpar). **Não define cooldown** (M9).
- Pastas sem sufixo **autorizadas** entram no scope guard (só `commit`); as não autorizadas continuam fora (D7 estrito, como no M6).
- O patch de segurança cobre as worktrees da própria pista (não as pastas autorizadas) e é salvo por tentativa (inclui reprompts e retentativas).
- Papéis com escrita (Developer/Tester) não têm patch: a worktree é o trabalho em curso. Violação do Tester (`tester_producao`) não tem restauração automática.
- `resume` depois de `scope_violation` segue do estágio salvo sem reavaliar a violação anterior (o baseline do scope guard é refeito por chamada). Fica a cargo de quem retoma.
- Os testes injetam os providers com `node fake-*.mjs`; o shim `.cmd` não passa prompts multilinha (limite conhecido do U11), então o pipeline com CLIs falsas NÃO exercita o caminho de shim.
- A cota continua com o padrão provisório do agy (pendência 5): os testes de fallback usam o cenário simulado.

**Pendências (estado)**
- (5) Cota real do `agy`: M9, sem mudança (`TODO(quota-real)`).
- (6) Locks pelo plano e `--repos`: **resolvida no M7a**. (7) `logs --follow`: **resolvida** (testada com tarefa ativa).
- (8) Leitura concorrente do lock: M8, sem mudança. (O lock de migrations tem TTL de 12 h; o dono morto já o torna órfão.)
- (9) Override do minimatch: rever quando o `@typescript-eslint` atualizar (sem mudança).
- Plano B do prompt do agy por arquivo: continua obrigatório só em ambiente com shim `.cmd`.
- (10) **Política de retenção do patch de segurança** (M10): hoje nada é apagado; cada chamada somente leitura gera um patch (até ~32 MiB de cópias). Decidir a limpeza (por idade ou ao `done`).
- Novas: cooldown de pista após cota (M9); `resume` sem confirmação após violação (avaliar `--force`/confirmação no M10); `lane release` não avisa se a tarefa dona tem locks/patches (M10).
- Publicação futura: remover/generalizar `examples/monorepo-dotnet-angular/` e as referências ao produto em `docs/00` (sem mudança).

**Respostas do usuário para o M7b (registradas ao fim do M7a; o M7b NÃO foi iniciado)**
1. Ambiente: o workspace real do projeto de referência e as CLIs logadas estão em **outro computador**, não neste. Nenhum `doctor` foi rodado no real; o M7b só pode começar quando houver acesso a esse ambiente (sessão nova lá). O plano B do prompt por arquivo continua sem decisão (depende de lá haver `.exe` ou só shim `.cmd`; no M0 e no M2 eram `.exe`).
2. Tarefa real: tipo **comentário/documentação XML** em uma classe do backend (.NET), sem migration, sem banco, sem pastas compartilhadas. **O texto exato e a classe ainda não foram informados**: pedir antes do `--dry-run`.
3. Worktrees da pista do Claude: o usuário **não tem certeza** de que estão na branch certa e sem alterações pendentes. Conferir com `orchestra doctor` (somente leitura, com autorização) e `lane status` antes do `run`.
4. Teto da primeira rodada: **12 chamadas reais, sem Opus** (`--tier 2`, escalada limitada a Haiku e Sonnet; parar e reportar se o teto ou uma violação ocorrer).
5. Regras do pipeline do projeto de referência: **os rótulos do M6 bastam por ora** (`src/core/rotulos.ts`); nenhuma leitura adicional foi autorizada. Conferir os rótulos no outro computador antes do M7b e ajustar se divergirem.

## M8 — Fila e duas pistas simultâneas (concluído, só CLIs falsas)

Zero chamadas reais a `claude -p` / `agy -p`; nada executado no workspace real do projeto de referência. O M7b continua pendente (outro computador, sessão nova).

**Feito**
- `core/scheduler.ts` e `orchestra queue add|list|start|stop|cancel`:
  - `queue add` cria a tarefa na fila (`fila: true`, `queued`) com `--tier/--authorize/--repos`. `queue start` roda em primeiro plano (um scheduler por workspace, lock `scheduler`); `--drain` sai quando a fila esvazia, `--interval` ajusta a rodada.
  - A cada rodada, da tarefa mais antiga para a mais nova: classifica (uma por vez, sem ocupar pista), ocupa a pista (`ocuparPista`: recusa pista ocupada, em cooldown ou com worktree suja) e dispara o pipeline como promessa independente. Resultado: no máximo 1 tarefa por pista, pistas diferentes em paralelo. O motivo da espera é gravado só quando muda (`waiting_lane`: "pista claude ocupada pela tarefa X", "em cooldown até…", "worktree … não está limpa: …"; `waiting_lock`: "lock migrations:app em uso pela tarefa X") e aparece em `orchestra status` e `queue list`.
  - Tarefa em `waiting_lock` segura a pista e só é re-despachada quando todos os locks de que precisa estão livres (sem um evento por rodada).
  - `queue stop` pede a parada (arquivo `scheduler.stop`, lido a cada rodada); `queue cancel <id>` cancela tarefa sem processo vivo e libera a pista que ela segurava (a worktree não é tocada).
  - `definirCooldown(cfg, lane, até)` em `lanes.ts` (só `lanes.json`). A detecção automática de cota/rate-limit continua sendo do M9.
- **Encerramento limpo** (`Scheduler.shutdown()`, ligado a SIGINT e SIGTERM no `queue start`): para de despachar, aborta o `AbortSignal` (as CLIs em curso têm a árvore de processos morta), as tarefas se marcam `needs_user: interrupted` (inclusive durante a classificação, sem gravar rota de fallback), `summary.md` é escrito, os locks de recurso e o do scheduler são liberados, e as pistas continuam com as tarefas (`lane release`). O 2º sinal usa o comportamento padrão do Node (sai já).
- **Aviso de sobreposição** (`core/overlap.ts`): ao fim do Planner, os arquivos das seções alterar/criar do plano (normalizados) são comparados com os de tarefas ativas em OUTRA pista e no mesmo repo lógico. Só avisa: campo `avisos` na tarefa, evento `overlap_warning`, linha `⚠` no `status` e item em "Pendências e riscos" do `summary.md`, nas duas tarefas. Nunca bloqueia. Mesma pista, repo diferente, arquivo diferente ou tarefa não ativa: sem aviso.
- **Pendência 8 (lock)**: o lock agora é publicado de forma atômica (conteúdo completo em temporário + `link`, que falha com EEXIST), então nenhum leitor vê arquivo vazio/parcial; a leitura tolera arquivo ilegível (até 20 releituras) e só trata como lixo o que está parado há mais de 5 s; remoção de órfão só se ainda for o mesmo órfão examinado. Teste de estresse com 8 processos reais (`test/integration/lock-stress.test.ts`): zero violações de exclusão mútua e zero leituras inválidas; o mesmo teste FALHA com a implementação antiga.
- `orchestra run --dry-run --classify`: no dry-run, faz a classificação real (uma chamada ao classificador); sem `--classify` continua usando `--tier` ou o tier padrão. Documentado no `--help` (e ignorado sem `--dry-run`).
- Testes: de 301 para 323 (22 novos). `scheduler.test.ts` (18 cenários), `lock-stress.test.ts`, mais os ajustes de `cli.test.ts`.

**Bugs reais encontrados pelos testes do M8 (e corrigidos)**
1. `liberarLock` comparava só o pid. Com o scheduler várias tarefas rodam no mesmo processo, e a tarefa que ia esperar o lock liberava o lock de OUTRA. Agora o pipeline libera passando o `taskId`.
2. O lock de `lanes.json` falhava na primeira recusa ("em uso por outro processo") quando duas tarefas terminavam juntas; agora tenta por até ~5 s.
3. Escrita concorrente de `task.json`: o aviso de sobreposição escreve na tarefa de outra pista enquanto ela escreve a si mesma. As atualizações de uma tarefa passam por uma fila em memória (sem perda de atualização no processo), e `rename`/leitura/`append` são retentados em `EPERM/EBUSY/EACCES` (antivírus/indexador no Windows).

**Critérios de aceite (todos com CLIs falsas)**
Paralelo entre pistas (janelas se sobrepõem; total < 80% da soma) · mesma pista serializada, na ordem · nunca mais de 1 por pista com 4 tarefas na fila · migration no mesmo repo serializada pelo lock (`waiting_lock` com motivo no `status`) · cooldown impede o despacho até expirar · pista suja impede o despacho · encerramento limpo (needs_user interrupted, filhos mortos, sem lock órfão, pistas liberáveis) · sobreposição avisa sem bloquear · estresse do lock · `--classify`. `typecheck`, `lint`, `build`, testes verdes; `npm audit` sem vulnerabilidades.

**Como verificar o Ctrl+C manualmente (Windows)**
O teste automatizado cobre o caminho programático (`shutdown()`); o `SIGINT` do console não é enviado por testes. Verificação manual, num workspace DESCARTÁVEL com as CLIs falsas (nunca no real):
1. Em `orchestra.config.json` do workspace de teste, aponte `bins.claude`/`bins.agy` para launchers das CLIs falsas, com `ORCH_FAKE_SCRIPT` apontando para um roteiro cujo `developer` tem `"delayMs": 120000`.
2. `orchestra queue add "teste A" --tier 2` e `orchestra queue add "teste B" --tier 3`; `orchestra queue start`.
3. Quando `orchestra status` mostrar as duas em `developing`, pressione Ctrl+C no terminal do scheduler. Esperado: a mensagem "Encerrando com segurança…", a saída "Scheduler encerrado." e o prompt de volta.
4. `orchestra status`: as duas em `needs_user [interrupted]`, com o alerta "tarefa interrompida: rode lane release…"; no Gerenciador de Tarefas, nenhum `node.exe` das CLIs falsas sobrando; `.orchestra\locks\` sem `*.lock`.
5. `orchestra lane release claude` e `orchestra lane release antigravity` (ou `orchestra resume <id>`).
SIGTERM não é entregue como sinal no Windows (o processo é encerrado à força); o encerramento limpo no Windows é por Ctrl+C ou `queue stop`.

**Decisões e limites**
- A fila só despacha tarefas com `fila: true`; tarefas de `orchestra run` não entram no scheduler (mas ele respeita a pista que elas ocupam).
- `queue cancel` não mata processo: tarefa em execução por outro processo vivo é recusada (use `queue stop` ou Ctrl+C).
- Um scheduler por workspace. Dois `queue start` no mesmo workspace: o segundo é recusado.
- A classificação é serial (uma por vez), para não disparar várias chamadas ao Flash ao mesmo tempo.
- O aviso de sobreposição compara caminhos exatamente como o plano os escreve (normalizados: `/`, minúsculas, sem `./`); planos que usam caminhos diferentes para o mesmo arquivo não casam.
- A suíte leva ~2,5 min (processos node das CLIs falsas; `scheduler.test.ts` tem timeout de 120 s por teste).

**Pendências (estado)**
- (5) Cota real do `agy`: M9, sem mudança (`TODO(quota-real)`); cooldown automático por cota também no M9.
- (8) Leitura concorrente do lock: **resolvida no M8**.
- (9) Override do minimatch: rever quando o `@typescript-eslint` atualizar.
- Plano B do prompt do agy por arquivo: obrigatório só em ambiente com shim `.cmd`.
- (10) Retenção do patch de segurança: M10.
- **M7b pendente**, a executar no outro computador, em sessão nova (ver as respostas registradas acima: falta o texto exato da tarefa e o estado das worktrees; teto de 12 chamadas, sem Opus).
- Publicação futura: remover/generalizar `examples/monorepo-dotnet-angular/` e as referências ao produto em `docs/00`.

## M9 — Robustez de cota e erros (concluído, só CLIs falsas e relógio injetável)

Zero chamadas reais a `claude -p` / `agy -p`; nada executado no workspace real do projeto de referência. O M7b continua pendente (outro computador, sessão nova).

**Feito**
- **Padrões de erro na config** (`errorPatterns.<provider>.{quota,rate-limit,overloaded,auth}`, regex sem diferenciar maiúsculas). Os provisórios estão em `config/defaults.json`; os do `orchestra.config.json` são **acrescentados** (não substituem). Regex inválida é recusada na validação, em PT-BR. **Para fechar a pendência 5** basta colar um trecho da mensagem real no workspace, por exemplo `"errorPatterns": { "antigravity": { "quota": ["trecho da mensagem real"] } }`, sem tocar em código. O texto bruto do erro agora acompanha a classificação (`RunError.detalhe`).
- **Cooldown por cota/rate-limit** (`core/cota.ts`, `lanes.ts`): o fim vem do horário extraído da mensagem por `resetAtFormats` (configurável; o do workspace vale primeiro): ISO, "retry after N seconds", "in N minutes/hours", "resets 3pm", "resets at 15:30". Sem horário (ou horário implausível: passado ou > 14 dias), `quota.defaultCooldownMin`. Persistido em `lanes.json` (`cooldownUntil` + `cooldownMotivo`), expira sozinho; o scheduler volta a despachar sem reinício. `status`, `lane status` e `queue list` mostram "cooldown até <ISO> (restam 1 h 30 min; motivo)".
- **Relógio injetável** (`DepsPipeline.agora`, `aleatorio`, `esperar`): cooldown, backoff e despacho não dependem do relógio real nos testes (a suíte do M9 não espera cooldown nem backoff de verdade).
- **Retries**: overloaded com backoff exponencial e jitter (`retries.backoffBaseMs` 1000, `backoffMaxMs` 60000; atraso = base·2^(n-1) · [0,5; 1,0]); timeout 1 retry; bad-output como no M7a. **Teto global** `retries.maxAttemptsPerCall` (padrão 6) por chamada de papel ⇒ `blocked: max_attempts`. **Nunca tenta durante o cooldown**: o cooldown é checado antes de CADA tentativa, inclusive retentativas; a tarefa fica em `waiting_lane`.
- **Quota**: a pista de origem entra em cooldown. Tier 4 ⇒ fallback para Claude Sonnet com o plano reaproveitado (`fallback_applied`, registrado no `summary.md`). Pista do Claude ocupada ⇒ `waiting_lane` (e, quando ela liberar, o scheduler/`resume` aplica o fallback sem esperar o cooldown do agy). Pista do Claude também em cooldown ⇒ `blocked: quota` com os dois horários e a previsão (a primeira pista que volta). Demais tiers ⇒ `blocked: quota` + cooldown.
- **Rate-limit** (mudança de comportamento, de acordo com docs/01 §8): em vez de `blocked: rate_limit`, a pista entra em cooldown e a tarefa fica `waiting_lane` ("rate-limit: pista claude em cooldown até …"); as outras tarefas da pista esperam; retoma sozinha pelo scheduler ou por `resume` depois do cooldown.
- **Auth e cli-missing**: `needs_user` com instruções em português (qual CLI, o que fazer, `orchestra resume <id>`), sem retry. Mensagens configuráveis em `messages.auth.<provider>` e `messages.cliMissing.<provider>` (placeholders `{id}`, `{bin}`, `{erro}`). A mensagem aparece na saída final do `run`/`resume` (novo campo `detalhe` na tarefa).
- **Trabalho parcial da pista de origem**: nunca descartado nem movido (nenhum comando de escrita no git); teste confere que o arquivo parcial continua na worktree do Antigravity e que não foi para a do Claude.
- Testes: de 323 para 365 (42 novos): `test/unit/m9-units.test.ts` (reset, backoff, config) e `test/integration/m9.test.ts` (17 cenários). Dois testes do M7a foram ajustados à regra nova (rate-limit ⇒ `waiting_lane`).

**Critérios de aceite (todos com CLIs falsas e relógio injetável)**
(a) fallback do tier 4 com plano reaproveitado, evento e summary · (b) quota em outro tier ⇒ blocked + cooldown (e resume só depois dele) · (c) cooldown expira e o MESMO scheduler despacha · (d) cooldown persiste após reinício do scheduler · (e) rate-limit no Claude: cooldown pelo "resets 3pm" e as tarefas esperam · (f) overloaded: backoff 750/1500/3000 ms (jitter 0,5) e depois blocked, 1+3 chamadas · (g) timeout: 1 retry e blocked · (h) auth e cli-missing: needs_user com instruções, 1 chamada, sem retry · (i) padrão de quota só na config reconhecido (sem ele: `failed: unknown_error`) · (j) duas pistas em cooldown ⇒ blocked com os dois horários e previsão · (k) status e lane status com horário e tempo restante.
`typecheck`, `lint`, `build` e testes verdes (**suíte: ~115 s** em 26 arquivos, 365 testes; 3 execuções seguidas verdes); `npm audit`: 0 vulnerabilidades. Nada escrito dentro de repositório gerenciado.

**Decisões e limites**
- "3 tentativas" do overloaded foi lido como 3 **retentativas** (`retries.overloaded: 3` ⇒ 4 chamadas no total), como no M7a e no docs/01 §8.
- O agy deixou de classificar "rate limit" como cota: agora é `rate-limit` (cooldown + espera). A cota do agy depende do padrão `quota` (provisório até a mensagem real).
- A classificação (Flash) que falha por cota ainda cai no tier padrão **sem** colocar a pista em cooldown (o classificador não expõe o tipo de erro). Anotado para o M10.
- `run --wait` não espera o cooldown dentro do processo quando ele surge no meio da tarefa: a tarefa fica estacionada (`waiting_lane`); use o scheduler ou `resume --wait`.
- Horários "resets 3pm" são interpretados no fuso local da máquina; se a mensagem real do agy usar outro fuso/formato, acrescente um formato em `resetAtFormats`.
- O cooldown é por pista (ferramenta), não por modelo.
- Endurecimento do lock descoberto numa falha intermitente do teste de estresse sob carga: `link`/`unlink` do lock são retentados em `EPERM/EBUSY/EACCES` (Windows) antes de cair no `wx` não atômico, e o worker do estresse agora reporta exceções (o teste exige zero).

**Pendências (estado)**
- (5) Cota real do `agy`: **continua aberta, mas agora resolvível só pela config** (`errorPatterns.antigravity.quota` e, se houver horário, `resetAtFormats`). Falta a mensagem real.
- (9) Override do minimatch: rever quando o `@typescript-eslint` atualizar.
- Plano B do prompt do agy por arquivo: obrigatório só em ambiente com shim `.cmd`.
- (10) Retenção do patch de segurança: M10.
- **(11) Separar testes lentos do ciclo rápido (M10)**: a suíte leva ~2 min (processos node das CLIs falsas); propor um conjunto rápido (unitários) e um completo (integração), por exemplo por pasta ou tag.
- **M7b pendente no outro computador**, em sessão nova (falta o texto exato da tarefa e o estado das worktrees; teto de 12 chamadas, sem Opus).
- Publicação futura: remover/generalizar `examples/monorepo-dotnet-angular/` e as referências ao produto em `docs/00`.

## M7b — Primeira execução real supervisionada (EM ANDAMENTO, não commitado)

**Pendências novas (registradas no preparo)**
- **(13) `orchestra doctor --lane <pista>`**: o doctor sempre percorre as worktrees das DUAS pistas (`PROVIDERS` em `core/doctor.ts`). Propor filtro `--lane` para verificar só as worktrees (e o binário) de uma pista, mantendo a isolação entre pistas. Alvo: M10.
- **Observação (M7b):** nesta execução o `doctor` completo foi **substituído por verificações manuais** (`--version` da CLI da pista, e `git rev-parse --abbrev-ref HEAD`, `git status --porcelain` e `git log --oneline -3` somente nas worktrees da pista do Claude), para respeitar a isolação das pistas: nenhuma worktree da pista do Antigravity foi lida, listada ou verificada.
- **(14) `orchestra lane status` sem argumento** itera as duas pistas e lê o `git status` das worktrees de ambas (`cli/commands/lane.ts`). Em execuções que devem isolar uma pista, usar sempre `lane status <pista>`. Avaliar um aviso ou um `--lane` obrigatório em modo isolado (M10).
- **(15) Defeito cosmético**: `core/visao.ts` (`linhasStatus`) imprime cada aviso de sobreposição duas vezes (laço de `t.avisos` duplicado). Corrigir no M10 (sem mudança de código nesta execução).

**Auditoria de leitura de git do `run --tier 2 --repos backend` (pista Claude), feita lendo o código**
- Toda leitura de git passa por `gitReadonly`/`gitReadonlyBuffer` e vem de 5 pontos, todos parametrizados pela pista da rota (`claude`): `ocuparPista` → `verificarWorktrees(cfg, lane)`; scope guard e patch de segurança → `planejarMonitoramento(cfg, lane, …)` (`worktrees[lane]` de cada repo; pastas sem sufixo só se autorizadas, e não há `--authorize`); `summary.ts` → `worktrees[t.route.lane]` dos repos da tarefa.
- Nenhum desses caminhos lê worktree da pista oposta. As pastas da pista oposta aparecem apenas como TEXTO (regras `deny` em `negarCaminhos` e "Pastas proibidas" no handoff), sem nenhuma leitura de disco ou git. `orchestra status` e `logs` leem só `lanes.json`/`task.json`/`events.jsonl`.
- Observação: a verificação de pista suja cobre as worktrees da pista de TODOS os repos lógicos do config, não só os de `--repos`.
- **(16) Convenção de branches por pista (M10):** cada repositório terá as branches `tasks/claude` e `tasks/antigravity` (uma por pista; confirmado pelo autor para as worktrees da pista do Claude nesta execução). A config deve conhecer isso (por exemplo `laneBranches` por ferramenta) e a checagem de pista pronta (`ocuparPista`/`verificarWorktrees`) deve verificar, em modo somente leitura (`rev-parse --abbrev-ref HEAD`) e **só na pista da tarefa**, que cada worktree está na branch esperada, recusando a execução se não estiver. Nota de nomes para a Fase 2 registrada em `docs/04` (`tasks/<ferramenta>--<id>`, nunca `tasks/<ferramenta>/<id>`).
- Pendências 13, 14 e 15 aceitas pelo autor.

**Ajustes de código antes da execução real (M7b, offline, CLIs falsas; entram no commit final do M7b)**
- **Allow-list de Bash por papel** no `--settings` (`permissions.allow`, além dos `deny`): developer/tester `Bash(dotnet build:*)`, `Bash(dotnet test:*)` + `Bash(git status|diff|log:*)`; planner/reviewer só `Bash(git status|diff|log:*)`. `providers/hardening.ts` (`bashPermitidoDoPapel`, `validarAllowBash`): uma trava recusa GERAR o arquivo se alguma regra de allow contiver `dotnet ef`, escrita do git (add, commit, push, reset, clean, restore, checkout, stash e afins), `curl`/`wget`, `rm`/`del`. Os `deny` de caminho ficam idênticos (24 regras). Motivo: com `--permission-prompts none`, o que não está permitido é negado, e o Developer precisa compilar.
- **`permission_denials` registradas**: `RunResult.permissionDenials` (resumo `{tool, alvo}`, alvo truncado em 200 caracteres); evento `permission_denied` em `events.jsonl`; `task.negacoes` (até 100); `orchestra status` mostra até 5 por tarefa; `summary.md` ganhou a seção "Negações de permissão" (sempre presente).
- CLI falsa: passo de roteiro `denials`. Testes: `test/integration/m7b-ajustes.test.ts` (23 novos; suíte: 388 testes verdes; typecheck, lint e build limpos). Inclui o teste de regressão do arquivo de settings gerado por papel.
- Texto da tarefa do M7b passou a terminar com a frase: validação pode se limitar a `dotnet build` da solution, sem a suíte completa (não é mudança de código: é parte do texto passado ao `run`).
- Dry-run de conferência (nova tarefa): handoffs +143 caracteres cada (a frase nova), `deny` idêntico ao anterior, `allow` novo; nenhuma CLI chamada.

**Pendências novas**
- **(17) Validar na execução real se a allow-list de Bash foi suficiente**, observando as `permission_denials` (status, summary e events). Se `dotnet build` ou `git diff` foram negados, ajustar a sintaxe das regras (prefixo `:*` vs. espaço) e registrar.
- **(18) Comparar `git diff --name-only` com os arquivos previstos nas seções 3 e 4 do PLANO** e sinalizar arquivos extras, no mínimo como aviso no `summary.md` (hoje o scope guard não distingue "outro arquivo da worktree" de uma alteração válida; só se vê no diff).

## M7b — resultado da primeira execução real (pista do Claude) — aguardando aprovação do autor, NÃO commitado

Detalhes (anonimizados) em `docs/probe-results/RESUMO.md` §11. Resumo: `done` (APPROVED + PASSED) em 3 iterações, 9 chamadas reais (teto 12), nenhum Opus, 0 violações de escopo, diff de 1 arquivo (+27/−0, só comentários), nada commitado, HEADs intactos.

**Divergências e defeitos encontrados (sem correção de código nesta etapa)**
- **(17) resolvida como "insuficiente"**: 14 `permission_denials`. Faltou cobrir a ferramenta `PowerShell` (Windows) e as formas `git -C <pasta>`/`cd <pasta> && …`. Propor: regras equivalentes para `PowerShell(dotnet build:*)`/`PowerShell(dotnet test:*)`/leitura de git, e uma forma de `git` com caminho que NÃO libere escrita (`git -C` genérico liberaria `git -C … add/commit`; testar a sintaxe de curinga antes). Alternativa: orientar no handoff a usar caminho absoluto em `dotnet build <sln>` e `git -C` só com subcomandos de leitura. Efeito prático: 2 iterações e 4 chamadas extras por falta de build.
- **(19) `planoIndicaMigration`** dá falso positivo com negação no formato "Migration: não." (regex de negação não cobre `: não`, "não mudam/afeta"). Adquiriu `migrations:<repo>` sem necessidade.
- **(20) `caminhosDoPlano`** conta "- Nenhum." como arquivo; contamina `arquivosPrevistos` e o aviso de sobreposição.
- **(21) O orquestrador aceita `TEST STATUS: PASSED` mesmo com critérios `[ ]` em aberto no TEST REPORT.** Avaliar um aviso no `summary.md`.
- **(nota)** O Planner em modo plan não grava arquivo (escrita negada) e devolve o plano no texto; o orquestrador já lida com isso (`cortarPlano`), mas o texto do agente inclui um preâmbulo no plano. Nenhuma ação necessária.
- **(18)** Confirmada a necessidade: o diff coube na previsão, mas nada compara `git diff --name-only` com as seções 3 e 4 do plano.
- **Operação:** o monitoramento de eventos com `cut` no fim do pipe reteve a saída em buffer e não alertou a tempo sobre as negações. Para execuções supervisionadas, usar `orchestra logs --follow` ou `grep --line-buffered` sem `cut` depois.
- A tarefa terminou `done`, a pista voltou a `livre`, e a worktree continua suja com o resultado (D10: nova tarefa só depois de o autor commitar ou limpar).

**Estado do repositório do orquestrador:** alterações não commitadas = código dos itens 1 e 2 do pré-M7b (allow-list e `permission_denials`), testes (388 verdes), docs (`CHANGELOG`, `04`, `RESUMO`). Commit "M7b: primeira execução real (pista Claude)" só após aprovação do autor.

## Ajustes pós-M7b (offline + validação real mínima)

Resposta às pendências (17), (19), (20), (21) e ao pedido de disjuntor. Zero chamadas reais no desenvolvimento; 3 chamadas reais só na validação da allow-list (abaixo).

**Feito**
- **Allow-list de Bash redesenhada** (`providers/hardening.ts`, `core/comandos.ts`): (a) a ferramenta `PowerShell` (nome exato visto em `permission_denials` e na ajuda da CLI) fica em `--disallowedTools` de TODOS os papéis; (b) regras de git com o caminho de cada worktree da tarefa fixado: `Bash(git -C <worktree> status|diff|log:*)`, somente leitura, nunca `git -C` genérico; (c) developer e tester: `Bash(dotnet build|test <solution absoluta>:*)`; a solution vem da nova chave opcional `repos.<r>.solution` (relativa à worktree, `.sln`/`.slnx`, sem `..`); sem ela o repo não ganha comandos dotnet; (d) a trava agora é uma LISTA BRANCA estrita: só `git [-C caminho] status|diff|log` e `dotnet build|test <solution>`, e recusa `dotnet ef`, escrita do git, `curl`/`wget`, `rm`/`del`, git genérico/`git -C` genérico e encadeamento (`; & | < > $` e crase); a trava olha o comando, não o caminho (um caminho com "rm" no nome não dispara); (e) o handoff ganhou a seção **"Comandos permitidos"** (pista do Claude) com as formas exatas, geradas junto com as regras (a mesma função), também no dry-run.
- **Disjuntor de permissão** (`limits.maxPermissionDenialsPerIteration`, padrão 3): negações somadas numa iteração ACIMA do limite param a tarefa em `needs_user: permission_denials` antes do próximo papel, com evento `permission_circuit_breaker`, detalhe com as últimas negações, e motivo no `status` e no `summary.md`. A contagem é por iteração e por execução do pipeline (um `resume` recomeça do zero). Limite 0 = qualquer negação para.
- **Defeito (19)**: `planoIndicaMigration` não trata mais "Migration: não." (nem "não mudam/afeta…") como positivo. O teste de tabela achou de quebra um defeito antigo no mesmo regex: o `\b` final não funcionava depois de letra acentuada ("não há", "será"); trocado por lookahead.
- **Defeito (20)**: `caminhosDeLista`/`caminhosDoPlano` ignoram "Nenhum", "Nenhuma.", "N/A", "—", "não há…" (`ehMarcadorVazio`), com pontuação e negrito.
- **Defeito (21)**: `pipeline.strictAcceptanceCriteria` (padrão `true`): `TEST STATUS: PASSED` com itens `[ ]` em aberto no TEST REPORT é inconsistência: um reprompt (pede verificar e marcar `[x]`, ou emitir FAILED) e, persistindo, `needs_user: acceptance_criteria_open`. `FAILED` com `[ ]` não é inconsistência.
- Testes: 464 verdes (de 388); typecheck, lint e build limpos. Cobrem o settings gerado por papel (allow exato, deny intacto, PowerShell em `--disallowedTools`), o handoff coerente com o settings, a trava (tabela), o disjuntor (abaixo, no limite, soma entre papéis, `resume`, limite 0 configurável), os critérios estritos e as tabelas dos três defeitos.

**Validação real da allow-list (3 chamadas, autorizadas; detalhes em `docs/probe-results/RESUMO.md` §12):** `git -C <worktree> status --porcelain`, `git -C <worktree> diff --stat` e `dotnet build <solution> --no-restore`, com o `--settings` gerado pelas funções do orquestrador: **0 negações** nas 3. A worktree ficou como estava (mesmo estado e HEAD).

**Pendências (estado)**
- (17) **Resolvida**: a allow-list redesenhada foi suficiente para os três comandos; falta ainda observá-la num pipeline completo (próxima execução real).
- (22) Disjuntor de permissão: **feito**.
- (23) A validação de allow-list não se aplica à pista do Antigravity: o `agy` não tem allow-list nem hardening efetivo (o scope guard é a única barreira ali). `comandosParaTarefa` devolve `undefined` para essa pista e o handoff dela não tem a seção "Comandos permitidos".
- (24) **Política de EOL**: o agente gravou CRLF no arquivo de trabalho onde o HEAD tem LF (conversão do checkout no Windows, sem efeito no diff). Avaliar se o orquestrador deve avisar (por exemplo, no `summary.md`) quando o EOL do arquivo alterado difere do índice. Sem ação agora.
- Riscos residuais da allow-list, para o M10: `git diff` aceita opções que gravam arquivo (`--output=`); `dotnet build/test` executa alvos definidos nos projetos (um Developer que edite um `.csproj` pode causar execução no build). O scope guard e a revisão do diff continuam sendo a barreira real.
- (18) Comparar `git diff --name-only` com as seções 3 e 4 do plano: continua aberta.

## Preparos do M7c (pista do Antigravity; offline, CLIs falsas, zero cota)

**Feito**
- **`laneBranches`** (config do workspace, opcional): branch esperada nas worktrees de cada pista (`claude: tasks/claude`, `antigravity: tasks/antigravity`). Antes de ocupar a pista, `ocuparPista` confere, SÓ nas worktrees da pista da tarefa, `git rev-parse --abbrev-ref HEAD` (nova forma na lista branca de git, somente leitura). Divergência = recusa clara (`worktree da pista X fora da branch esperada: repo (está em A, esperada B)`), a tarefa fica `waiting_lane` e nada é alterado. Sem `laneBranches`, nada é conferido. **Pendência (16): resolvida.**
- **Guarda cruzada** (`access.crossLaneGuard`, padrão `false`): com a OUTRA pista ociosa, o scope guard tira snapshot (status, HEAD e hash de conteúdo, só leitura) de todas as worktrees da outra pista antes e depois de CADA chamada de agente (inclusive retentativas); qualquer diferença (arquivo, status, HEAD) vira `needs_user: scope_violation` (tipo `outra_pista_alterada`, para qualquer papel). Não exige limpeza: a worktree pode estar suja desde antes, compara-se antes × depois. Com a outra pista ocupada, a guarda é DESLIGADA com aviso no `status` e evento `cross_lane_guard`; se a outra pista é ocupada DURANTE a chamada, a comparação daquela chamada é descartada (a mudança pode ser legítima) e o aviso é registrado. Cada verificação gera o evento `cross_lane_guard_checked`; o `summary.md` traz "Guarda cruzada (outra pista): N verificação(ões); nenhuma diferença".
- **Handoff do Antigravity: "Comandos recomendados"** (`comandosRecomendadosParaTarefa`): `git -C <worktree> status --porcelain | diff --stat | log --oneline -5` e, para developer e tester, `dotnet build <solution absoluta> --no-restore` (sem `dotnet test`), com a instrução de NÃO usar `cd` nem pipes nem encadear. É recomendação: o `agy` não tem allow-list (a seção "Comandos permitidos" continua só na pista do Claude). Também no dry-run.
- Testes: `test/integration/m7c-preparos.test.ts` (branch certa/errada/mista/sem config, run recusado sem chamar CLI, guarda sem diferenças com a outra worktree já suja, escrita na outra pista, commit na outra pista, outra pista ocupada, guarda desligada por padrão, seção de comandos por papel e no dry-run).

**Riscos residuais registrados (M10)**
- `git diff` aceita `--output=<arquivo>` (grava arquivo); a allow-list do Claude casa por prefixo (`git -C <wt> diff:*`). Na pista do agy não há allow-list. O scope guard (e, agora, a guarda cruzada) detecta o efeito; a prevenção fica para o M10.
- `dotnet build/test` executam alvos definidos nos projetos: um Developer que edite um `.csproj`/`.targets` pode causar execução arbitrária no build seguinte.
- **(25) Pendência:** negar `--output` em `git diff` (regra de deny específica na pista do Claude e verificação do comando na trava) — M10.

## M7c — Primeira execução real na pista do Antigravity (tier 1) — aguardando aprovação do autor, NÃO commitado

Detalhes (anonimizados) em `docs/probe-results/RESUMO.md` §13. Resumo: `done` (APPROVED + PASSED) na 1ª iteração, 4 chamadas reais no run (+2 do pré-teste B-1), só `gemini-3.8-flash-low`, ~2 min 35 s, 0 negações, 0 violações, guarda cruzada com 4 verificações e 0 diferenças. Diff de 1 arquivo: +27/−0, só comentários `<summary>` em português; sem alteração de EOL. Nenhuma outra worktree (8 verificadas) alterada; HEADs intactos; nada commitado em repo projeto de referência.

**Achados**
- B-1: o `agy` (accept-edits) executa `git -C <worktree> status` e `dotnet build <sln> --no-restore` sem pedir confirmação. O build rodou em segundo plano e o agy esperou (stderr: "root agent idle; waiting up to …").
- **O teto de 14 chamadas reais foi só vigilância do operador (pendência 27):** o código não tem contador de chamadas (só `maxAttemptsPerCall`, `maxIterations` e o disjuntor de permissão).
- **A varredura de pastas sem sufixo NÃO é conclusiva.** `--output-format json` do agy só traz a resposta final, sem rastro de ferramentas: a saída bruta não mostra quais caminhos o agente acessou. A varredura achou só referências esperadas às worktrees `-antigravity` (e `-claude` apenas nas listas de proibidas dos handoffs), mas isso não prova ausência de acesso. O scope guard não monitora as pastas sem sufixo e o agente delas estava ativo; só o prompt as protege.
- Build conferido pelo operador depois do run (mesmo comando, `--no-restore`): 0 erros e 12 avisos (todos NU1701, pacote de terceiros), igual ao TEST REPORT. Os 5574 (pré-teste) e 1602 (DEV REPORT) são relatos do agy não confirmados.
- Worktree antigravity do backend segue suja com o resultado (D10): nova tarefa nessa pista só depois de o autor commitar ou limpar.

**Pendências para o M10 (não corrigidas)**
- (23) O `agy` não tem allow/deny efetivo; comandos são só recomendação (já registrada).
- (26) O `run --dry-run` imprime o caminho do `summary.md`, mas o arquivo não é criado.
- (27) Teto de chamadas reais por run/sessão (ex.: `limits.maxRealCalls`) imposto pelo código.
- (28) Varredura de caminhos no `agy`: avaliar `--output-format stream-json` (U9) para ter rastro de ferramentas.
- (29) `dry-run` cria registros de tarefa `done` no stateDir (ruído em `status`); avaliar marcar/separar.

## Fase 1 — Execução paralela das duas pistas (Claude e Antigravity) — PARCIAL

**Item 3 da definição de pronto: NÃO fechado.** A concorrência foi provada (168,6 s de sobreposição entre chamadas das duas pistas), mas a tarefa da pista Claude parou por interrupção manual do operador, não por conclusão do pipeline. Fecha só quando as duas pistas terminarem sozinhas, em paralelo, depois da pendência 31.

Detalhes (anonimizados) em `docs/probe-results/RESUMO.md` §14. Tarefas diferentes em arquivos diferentes do mesmo repo (documentação XML `<summary>`), uma por pista, disparadas ao mesmo tempo no mesmo workspace.

**Resultado**
- **Antigravity** (tier 1, `gemini-3.8-flash-low`): `done` na 1ª iteração, 4 chamadas (~3 min); diff +85/−0 em 1 arquivo.
- **Claude** (tier 2, `claude-haiku-5-5`): diff correto desde a 1ª iteração (+23/−0 em 1 arquivo), mas o Tester deu `FAILED` nas iterações 1 e 2 pelo critério "UTF-8 sem BOM não verificável com os comandos liberados". O operador (a sessão do Claude Code que supervisionava) interrompeu o run na 8ª chamada, por `taskkill`, para não gastar cota compartilhada num loop determinístico. **Essa interrupção foi decisão do operador fora da lista de condições da execução; foi aceita pelo autor.** A pista Claude fica ocupada até `lane release`.
- Chamadas reais: Claude 8 (Planner 1, Developer 3, Reviewer 1, Tester 3 incl. 1 reprompt; a última interrompida), agy 4. Teto de 12 por ferramenta respeitado (por vigilância, pendência 27).
- Concorrência: 168,6 s de chamadas sobrepostas (as duas pistas rodaram Planner, Developer, Reviewer e Tester simultaneamente), sem locks compartilhados, 0 negações, 0 violações; retrato das 8 worktrees antes × depois: só os dois alvos mudaram, cada um na sua pista.
- Build conferido pelo operador nas duas worktrees: 0 erros, 12 avisos (NU1701 e similares); baseline completo: 1602 avisos.

**Achados**
- A guarda cruzada se desliga sozinha com as duas pistas ocupadas (por desenho); a pista que começa primeiro tem a guarda ativa até a outra ocupar. Interferência entre pistas só é detectável por comparação externa (retrato das worktrees).
- O limite de tier da execução (Claude ≤ 2, agy ≤ 1) só foi imposto por código via config temporária `routing.escalateAfterIteration: 6` (revertida ao final).
- `status` continua poluído por dry-runs (7 de 9 tarefas listadas) e pelo bloco de negações do M7b (pendência 29 confirmada); o dry-run continua imprimindo o caminho de um `summary.md` inexistente (26 confirmada).
- Varredura de pastas sem sufixo: só as regras `deny` geradas pelo orquestrador nos `*.settings.json` da pista Claude as citam; o stdout dos agentes tem 0 ocorrências e a CLI do Claude registrou 0 negações. Na pista agy a varredura continua inconclusiva (28).

**Pendências novas para o M10 (não corrigidas)**
- (30, baixa) `providers.test.ts › flags de isolamento…` estoura o timeout padrão de 5 s sob carga (dois `dotnet build` em paralelo); 3/3 verde isolado. Subir o timeout do arquivo ou isolar.
- (31, média) Loop determinístico no Tester do Claude: o critério "UTF-8 sem BOM" (regra do workspace) não é verificável porque os "Comandos permitidos" só liberam `git … diff --stat`, e `strictAcceptanceCriteria` trata `[ ]` como falha. Consome ~4 chamadas por iteração sem convergir. **Decisão do autor — ordem de tratamento:** (a) quebra-loop quando o mesmo motivo de falha se repete em iterações consecutivas (`needs_user`); (b) regra no handoff do Planner: critérios de aceite só podem exigir o que é verificável com os comandos permitidos; (c) **sem** liberar `head -c` e **sem** criar a categoria "não verificável por ambiente".
- (32, média) Sem teto de tier no código (`routing.maxTier` por pista/execução): a regra "pista para com `needs_user` se a escalada passar do limite" não é implementável sem config temporária.
- (33, baixa) Guarda cruzada desligada no paralelo: avaliar guarda por pasta alvo (comparar apenas fora dos arquivos previstos no plano) para funcionar com as duas pistas ocupadas.
- Reforço de (27): o teto de chamadas por ferramenta é só vigilância do operador; um contador no orquestrador (e parada limpa em N) evitaria o `taskkill` manual.
- **Achado de qualidade (Flash):** alguns `<summary>` gerados pelo `gemini-3.8-flash-low` trazem exemplos genéricos inventados, que não vêm do código (suposições sobre o que o campo "poderia" conter). A revisão humana do diff continua necessária mesmo com Reviewer e Tester aprovando.

**Regra operacional para o futuro (aceita pelo autor):** o mesmo motivo de falha duas vezes seguidas = parar a execução e perguntar ao autor, em vez de seguir ou interromper por conta própria.

## M10a (bloco A) — quebra-loop, teto de tier e teto de chamadas (offline, CLIs falsas, zero cota)

Corrige as pendências 31 (a, b), 32 e 27. Zero chamadas reais. Cada item tem testes que falham no código anterior (17 dos 21 testes de integração falham contra o código do commit anterior; os 4 que passam são controles) e passam no novo.

**Feito**
- **A-1 (31a) quebra-loop** (`limits.maxRepeatedFailure`, padrão 2; 0 desliga; 1 é inválido): Tester `FAILED` ou Reviewer `REJECTED` pelo MESMO motivo em falhas consecutivas do mesmo papel ⇒ `needs_user: repeated_failure`, sem nova iteração. "Mesmo motivo": itens reprovados (critérios `[ ]` e itens de "Falhas:" do TEST REPORT; findings do REVIEW REPORT sem `arquivo:linha`) reduzidos ao conjunto de palavras significativas do título; item igual com sobreposição `|A∩B|/min(|A|,|B|) >= 0,6`; falha igual se os dois conjuntos são não vazios e cada item casa com algum do outro. Sem itens extraíveis nunca é "igual". Aprovação zera a contagem. Cálculo e exemplos: `core/limites.ts` e `docs/02` §10.
- **A-2 (31b) critérios verificáveis**: o handoff do Planner traz a regra "Critérios de aceite verificáveis" com os comandos do Tester da pista (também no dry-run). Validador estático do PLANO: a seção de critérios é confrontada com `pipeline.unverifiableCriteriaPatterns` (regex configurável, padrão: BOM, bytes, encoding, UTF-8, CRLF/fim de linha); casando, reprompt ao Planner (1x) e, persistindo, `needs_user: unverifiable_criteria`. Não libera `head -c` e não cria a categoria "não verificável por ambiente" (decisão do autor). Risco conhecido: falso positivo se uma tarefa legitimamente precisar de um critério de encoding; nesse caso esvazie a lista no workspace.
- **A-3 (32) teto de tier** (`routing.maxTierByLane` e `--max-tier` por run, vence o mais restritivo): `needs_user: tier_ceiling` ANTES de qualquer chamada na rota acima do teto: checado na barreira de cada chamada (rota inicial), na escalada (a rota escalada fica gravada) e no fallback de cota (teto da pista de destino). Escalar esforço dentro do mesmo tier não é mudança de tier e continua permitido. Substitui o uso temporário de `escalateAfterIteration`.
- **A-4 (27) teto de chamadas reais** (`limits.maxRealCallsPerRun` por ferramenta e `--max-calls` por run, vence o mais restritivo): contador persistido em `task.json` (`chamadasReais`), gravado ANTES de cada chamada (conta a interrompida), inclui reprompts, retentativas e o classificador (este conta, não é barrado). `needs_user: call_cap` antes da chamada que ultrapassaria o teto. `role_started` traz `chamada` e `teto`; o `summary.md` mostra a contagem por ferramenta; `resume` não zera o contador. As flags existem em `run` e `queue add`.
- Config de exemplo (`examples/`) com os tetos; `defaults.json` com `maxRepeatedFailure: 2`, `maxRealCallsPerRun: {}`, `maxTierByLane: {}` e os padrões de critérios não verificáveis.

**Decisões**
- O teto vale por tarefa/run (persistido na tarefa), não por sessão do operador: um `resume` continua do mesmo contador.
- O classificador conta mas não é bloqueado (o teto é checado antes das chamadas de papel).
- Falha repetida é por papel (Tester e Reviewer separados), não cruzada.
- Efeito colateral de segurança do A-3: um `resume` com o mesmo teto de tier para na hora, sem chamada.

**A-5 (33) guarda cruzada com as duas pistas ocupadas: só análise, NÃO implementado**
O problema de fundo é a atribuição: com as duas pistas ocupadas, uma mudança na worktree da outra pista durante uma chamada pode ser legítima (o agente dela) ou invasão.
1. **Plano × diff por pista (pendência 18)** — ao fim de cada estágio, os arquivos alterados em cada worktree precisam estar entre os previstos no PLANO da tarefa dessa pista (+ testes). Custo: baixo (o `diff --name-only` já é lido e `arquivosPrevistos` já existe). Risco: não diz QUEM escreveu; falso positivo com arquivo legítimo fora do plano (vira aviso, não bloqueio) e com caminhos escritos de forma diferente. Detecta a invasão só quando o arquivo invadido não está no plano da vítima.
2. **Snapshots nas lacunas + reconciliação final** — snapshot da worktree de cada pista também ENTRE as chamadas dela (nas lacunas, a única escritora possível seria a outra pista ou o humano), e reconciliação ao fim de cada tarefa: tudo o que mudou em cada worktree está nos arquivos previstos. Custo: médio (leitura extra de git no scheduler/pipeline; janelas curtas de 0,3–3 s). Risco: não cobre escrita DURANTE a chamada da vítima, que é o caso principal.
3. **Isolamento por permissão do sistema** — negar escrita (ACL do Windows via `icacls`, ou executar cada CLI com usuário/token restrito) nas worktrees da outra pista durante a execução. Custo: alto (administração de ACL, restauração em caso de queda, interação com antivírus/indexador). Benefício: prevenção real e atribuição certa. Risco: rompe se o processo for morto sem restaurar; exige cuidado com `lane release`.
Recomendação: 1 agora (reaproveita a pendência 18), 2 se o item 1 deixar lacunas observadas; 3 só se houver incidente real.

**Verificação**: `typecheck`, `lint`, `build` e testes verdes (ver o relatório; os testes novos: `test/unit/m10a-units.test.ts` e `test/integration/m10a.test.ts`).

**Pendências (estado)**
- (31) a e b: **feitas**; c (sem liberar `head -c`, sem categoria nova): respeitada. (32) e (27): **feitas**. (33): análise acima.
- Para o M10b: 26, 29, 13, 25, 30, 10, 23, 28, 5 (e a decisão sobre a guarda cruzada, A-5).

## M10a (bloco B) — registro pré-execução (11/11/2026)

- **Suíte aceita como flaky de carga (decisão do autor):** a suíte completa falhou em duas rodadas (6 e 4 falhas, conjuntos diferentes) com a máquina carregada por `ng build`/`ng serve` de outro agente; `lanes`, `m9` e `scope-guard` passam em série (33/33). Não foi rodada de novo.
- **Pendência 30 ampliada (M10b):** além de `providers.test.ts`, cobre `m9.test.ts`, `lanes.test.ts` e `scope-guard.test.ts` (timeouts de 5 s/10 s sob carga). **Ligada à pendência 12.**
- **Investigar (M10b), não tratar só como carga:** `ENOENT` em `link` ao criar o lock temporário (`lanes.lock.<pid>.<id>.tmp` → `lanes.lock`), visto em `m9.test.ts` na rodada 1. Reproduzir com loop de testes sob carga artificial antes de concluir que é só lentidão (possível corrida na criação/remoção do lock ou do diretório temporário).

## M10a (bloco B) — reteste paralelo das pistas (PARCIAL: quebra-loop validado, item 3 aberto)

Detalhes (anonimizados) em `docs/probe-results/RESUMO.md` §15. Execução paralela real com `--max-calls 8 --max-tier claude=2,antigravity=1` (impostos pelo código, sem config temporária).

**Resultado**
- **Antigravity** (tier 1, esforço `low` sem escalar): `done` na 1ª iteração, 4 chamadas, +85/−0 em 1 arquivo.
- **Claude** (tier 2): `needs_user: repeated_failure` em 6 chamadas (Reviewer APPROVED; Tester FAILED nas iterações 1 e 2). **Quebra-loop validado em produção (parou em 6 chamadas, sem taskkill).**
- Concorrência: 353,8 s de sobreposição entre chamadas das duas pistas. 0 negações, 0 violações, retrato das 8 worktrees antes × depois: só os dois alvos mudaram. Build nas duas worktrees: 0 erros, 12 avisos.
- **Item 3 da definição de pronto continua ABERTO** (a pista Claude parou por `repeated_failure`, não por `done`).

**Causa da parada:** o Planner incluiu `dotnet test` da solução inteira apesar da frase de validação; o Tester rodou a suíte e reprovou por falhas em outros módulos, ignorando o critério do plano "sem falha atribuível a este arquivo".

**Decisão (autor):** a frase de validação é texto livre e não basta. Será imposta por código com um **modo build-only**: negar `dotnet test` ao Developer e ao Tester da pista Claude. No agy fica como recomendação (pendência 23).

**Pendências novas (M10b)**
- (34) Modo build-only imposto por código (acima): config/flag por run que remove `dotnet test` da allow-list e do handoff (Claude).
- (35) Falso positivo de migration com "Migration necessária? Não." (família da 19): `plan_ready` marcou `migration: true` e adquiriu `migrations:backend`, que serializa tarefas que poderiam rodar em paralelo.
- (36) O Planner ignora a frase de validação do texto da tarefa e inclui `dotnet test` da solução inteira.
- (37) O Tester não aplica literalmente o critério "atribuível a este arquivo": marca `[ ]` por falhas gerais de outros módulos.
- (38) Defeito do monitor ao vivo (da sessão do operador, não do orquestrador): o filtro de eventos não emitiu nenhuma notificação; o acompanhamento foi pelo disco.
- Reconfirmado: qualidade do Flash (exemplos genéricos inventados nos `<summary>`); revisão humana necessária.

## M10a-2 (bloco A) — validação build-only, regra literal de critérios e migration (offline, CLIs falsas, zero cota)

Corrige as pendências 34, 35, 36 e 37 do bloco B. Zero chamadas reais. Testes novos: `test/unit/m10a2-units.test.ts` (28) e `test/integration/m10a2.test.ts` (13); no código anterior 25 dos 41 falham (os 16 que passam são controles e casos positivos).

**Feito**
- **A-1 (34, 36) modo de validação imposto por código:** flag `--validation build-only|full` em `run` e `queue add` (padrão `full`, comportamento anterior intacto; valor inválido ⇒ exit 1). Gravado em `task.json` (`validacao`), preservado no `resume`, mostrado no `summary.md`. Em `build-only`, na pista Claude, `dotnet test` sai da allow-list efetiva do Developer e do Tester (regras do `--settings` e formas do handoff saem da mesma função); todos os handoffs trazem a seção "Validação (build-only)" (derivada do modo, não do texto da tarefa, também no dry-run); o Planner recebe a regra de que critérios (seção 8) e estratégia de testes (seção 9) só podem usar `dotnet build` e `git status|diff --stat|log`. Na pista do Antigravity vira recomendação no handoff ("não imposta por permissão"); a limitação segue na pendência 23. Sem chave nova de config (o modo é por run): `defaults.json` e o exemplo não mudam.
- **A-2 (37) regra literal de critérios (handoff do Tester):** cada critério é avaliado exatamente como escrito; "sem falha atribuível aos arquivos alterados" não reprova por falhas em outros módulos quando `git diff --stat` mostra que só os alvos mudaram, e o Tester cita a evidência; critério mais amplo ("todos os testes passam") não atendido continua `[ ]` e FAILED. `strictAcceptanceCriteria` intacto; nenhuma categoria "não verificável por ambiente".
- **A-3 (35) falso positivo de migration:** a negação ganhou a forma de pergunta/resposta (`? Não`, `? Nenhuma`): "Migration necessária? Não.", "Requer migration? não" deixam de indicar migration (e de adquirir `migrations:<repo>`); "Migration necessária? Sim", "Será necessária uma migration" e negações com ressalva ("Não, mas criar índice") continuam positivas. Reproduzido antes da correção com a frase real do plano do bloco B (3 dos 6 casos negativos davam `true`).

**Decisões**
- O modo não é inferido do texto livre (o Planner ignorou a frase no bloco B); só a flag define.
- `build-only` não bloqueia o Planner/Reviewer (já não têm dotnet); atua em Developer e Tester.
- A regra literal é texto de handoff, sem mudança no parser do TEST REPORT (o rigor de `[ ]` continua do orquestrador).

**Pendências (estado)** 34, 35, 36, 37: tratadas neste bloco; 38 (monitor da sessão, não é do orquestrador) fora de escopo. As demais ficam para o M10b: 30 (ampliada, ligada à 12), 12, 18, 26, 29, 13, 25, 10, 23, 28, 5.

## M10a-2 (bloco B) — reteste paralelo com validação build-only (fecha o item 3, sob build-only)

Detalhes (anonimizados) em `docs/probe-results/RESUMO.md` §16. Execução paralela real com `--validation build-only --max-calls 8 --max-tier claude=2,antigravity=1`.

**Resultado:** as DUAS pistas `done` (APPROVED + PASSED) na iteração 1, 4 chamadas cada (teto 8), Claude `claude-haiku-5-5` (+18/−0, 1 arquivo) e Antigravity `gemini-3.8-flash-low` (+85/−0, 1 arquivo). 0 negações, 0 violações, 0 escaladas; sobreposição total de 269,0 s; retrato das 8 worktrees antes × depois: só os dois alvos mudaram; build das duas worktrees com 0 erros e 12 avisos.

**Escopo do fechamento (expresso):**
- **O item 3 da definição de pronto fechou SOB `--validation build-only`.** O modo `full` (com `dotnet test`) NÃO foi reexecutado em produção depois da falha anterior (suíte completa com falhas em outros módulos).
- **A regra literal do A-2 só está validada por teste de conteúdo (pendência 40), não exercida em produção:** em `build-only` o Tester não tentou `dotnet test` nem encontrou falha de outro módulo.
- A-1 validado em produção (settings do developer e do tester sem `dotnet test`; 0 negações) e A-3 observado (plano sem migration não tomou lock).

**Pendências novas (M10b)**
- (39, baixa) Parser de arquivos previstos conta sub-itens (propriedades) da seção 3 como arquivos (`plan_ready.arquivos: 7` para 1 arquivo); família da 20. **Corrigir antes da 18 (plano × diff), porque contamina a comparação.**
- (40, média) Exercitar a regra literal do A-2 em produção (falha de outro módulo com critério "atribuível").
- (41, informativa) Acompanhamento por script que lê os eventos do disco funcionou (mitiga a 38).
- Reconfirmado: qualidade do Flash (revisão humana necessária); guarda cruzada desligada no paralelo (33).

## M10b1 — confiabilidade: testes estáveis e plano × diff por pista (offline, CLIs falsas, zero cota)

Pendências tratadas: 30, 12, 11 (B1-1) e 39, 18 (B1-2). Nenhuma chamada real; nenhuma worktree tocada. Testes novos: 22 unitários e 10 de integração do B1-2, `locks-disputa` (3), `test-split` (3) e 2 de causa do `ENOENT` em `lock-stress`; os testes novos do B1-2 falham no código anterior (18 de 34).

**B1-1 — testes intermitentes**
- **Medição** (`scripts/flaky-loop.mjs`, `npm run flaky`): os 6 arquivos afetados (m9, lanes, scope-guard, lock-stress, providers, state-locks; 70 testes) em loop sob carga artificial de 4 dos 8 núcleos. Carga só de CPU (perfil v1): 0 falhas em 6 execuções, não reproduzia o problema; o perfil v2 (CPU + escrita, leitura e remoção de arquivos de 512 KB + leitura de arquivos grandes, o que um `ng build` faz e deixa o antivírus lento) foi usado em tudo o que segue.
- **Antes** (código do commit anterior, perfil v2): **30 execuções, 0 falhas (0,0%)**, mediana 109 s. A suíte completa só falhou antes com a máquina muito carregada (463 s por rodada, `ng build`/`ng serve` do outro agente): essa carga não é reproduzível dentro do limite de metade dos núcleos, então o conjunto afetado não mostra falha numérica no "antes".
- **Depois** (código final, mesmo perfil e mesmos arquivos): **32 execuções, 0 falhas (0,0%)**, mediana 119 s. Duas rodadas anteriores do "depois" foram descartadas e reiniciadas porque o loop achou defeitos: (1) uma asserção estreita demais de um teste novo meu (no Windows, abrir arquivo em pasta em remoção dá `EPERM/open`, não só `ENOENT`): corrigida; (2) uma corrida real no produto, abaixo.
- **Causa do `ENOENT` em `link` (m9) — isolamento de teste, não corrida no lock.** Reproduzido de forma determinística: removendo a pasta de estado no meio de `adquirirLock`, 19 de 300 tentativas falham com `ENOENT/link` e 104 com `ENOENT/open` (o `writeFile` do temporário funciona e o `link` falha porque a pasta sumiu); sem remoção concorrente, 200 aquisições simultâneas dão 0 falhas e um único dono por lock. O gatilho nos testes: um `Scheduler` de um teste que falhou ficava vivo (sem `shutdown`) e operava locks quando o `reset` do próximo teste apagava a pasta de estado. Correção: `m9` e `scheduler` registram cada `Scheduler` e o encerram em `afterEach`, antes da limpeza. Testes (`lock-stress`): o controle sem remoção e a verificação de que, com remoção, só ocorrem erros de "pasta sumida" (`ENOENT`; no Windows também `EPERM`/`EBUSY`/`EACCES`), nunca outro tipo.
- **Corrida real no produto, achada pelo loop (a única do produto):** em `adquirirLock`, o `link` dava `EEXIST` (alguém tem o lock) e, ao ler, o arquivo já tinha sido liberado; o código tratava isso como "tenta de novo" consumindo uma das 3 tentativas, e três voltas seguidas lançavam "não foi possível adquirir o lock" (8 processos disputando). Reproduzida por teste determinístico (`test/unit/locks-disputa.test.ts`, `link` simulado). Correção: voltas "existia e sumiu" não consomem as 3 tentativas de órfão/ilegível; até 40 voltas com pausa de 2–20 ms; esgotadas, devolve "ocupado" (`ok: false`, dono desconhecido, pid 0) em vez de lançar. Loop focado só no `lock-stress`, mesma carga: antes **3 falhas em 40 (7,5%)**, depois **0 em 40**.
- **Timeouts explícitos** (`test/helpers/timeouts.ts`, `usarTimeouts`): `lanes` e `scope-guard` (`git`: 30 s de teste, 60 s de hook), `providers` e `lock-stress` (`lento`); os demais arquivos que já declaravam timeout seguem como estavam. O padrão global continua o do vitest.
- **Separação rápido/lento (pendência 11):** `vitest.config.ts` (rápida: 27 arquivos, 440 testes, ~8 s em máquina calma), `vitest.slow.config.ts` (9 arquivos: pipeline, m10a, m10a2, m10b1, m9, scheduler, m7b-ajustes, m7c-preparos, lock-stress; ~950 s somados em máquina calma) e `vitest.all.config.ts`; scripts `npm test`, `npm run test:slow`, `npm run test:all`. `test/unit/test-split.test.ts` impede a lista de ficar defasada.
- **Pendência 12:** não há definição numerada da (12) nos docs; foi tratada como a parte do isolamento/locks desta investigação (ENOENT de lock e disputa no lock) e fica registrada aqui; se for outro assunto, reabrir.

**B1-2 — parser de arquivos previstos (39) e plano × diff (18, decisão A-5 opção 1)**
- **39:** `caminhosDoPlano` contava cada linha da seção 3 como arquivo, inclusive sub-itens que descrevem propriedades (fixture genérica no formato real: 1 arquivo + 6 sub-itens ⇒ 7 itens; o primeiro vinha com a descrição colada). Agora só contam caminhos de arquivo/pasta: no nível principal vale o primeiro caminho da linha (entre crases, depois nas palavras); sub-itens só se começarem por um caminho; identificadores, `///`, URL e "N/A" não contam; extensões conhecidas ou separador de pasta.
- **18:** `pipeline.planDiffCheck` = `warn` (padrão) | `block` | `off`. Depois do Developer, compara o status do git (só leitura) da worktree da pista, nos repos da tarefa, com os arquivos das seções 3 e 4 (testes de `testPathGlobs` sempre aceitos; prefixo da worktree relativo ou absoluto tolerado; pasta prevista cobre o que está dentro; sufixo só em fronteira de segmento). `warn`: evento `plan_diff_mismatch` + `task.planDiff` + seção "Plano × diff" no handoff do Reviewer + linha no `summary.md`; `block`: `needs_user: plan_diff_mismatch` (a etapa seguinte já está gravada: `resume` segue sem repetir o Developer); `off`: não compara. Plano sem lista de arquivos: evento `plan_diff_skipped`. `defaults.json`, o exemplo e os docs 01, 02 e 03 foram atualizados.
- **A-5 (33) registrado:** o plano × diff **mitiga** o risco da guarda cruzada desligada com as duas pistas ocupadas **dentro de cada pista** (aponta arquivo fora do plano e previsto não alterado). Não diz QUEM escreveu e não substitui a guarda cruzada: a pendência 33 continua aberta.

**Decisões**
- O loop de intermitência vai para o repositório (`scripts/flaky-loop.mjs`) porque a medição precisa ser repetível; sem dados pessoais.
- Plano × diff padrão `warn` (não bloqueia); `block` fica para quem quiser parar a tarefa.
- Dono desconhecido (pid 0) para disputa que não acaba: o chamador trata como ocupado (mesmo marcador do arquivo ilegível).

**Defeitos e pendências novas (para o M10b2)**
- (42, baixa) A carga do loop de intermitência não reproduz a carga de um `ng build` completo: o "antes" deu 0%. Se a intermitência voltar na suíte completa, medir de novo com a carga real.
- (43, baixa) `arquivosPrevistos` guarda os caminhos normalizados em minúsculas (`normalizarCaminhoPrevisto`); o plano × diff relê o plano para exibir os nomes originais, mas o campo persistido continua em minúsculas.

## Achado operacional (12–13/11)

Em 12–13/11, worktrees com sufixo apareceram com trabalho real e commits de origem externa (não do orquestrador); o bloco B do M10b2 (execução de aceite real) foi adiado até as pistas voltarem a ficar limpas. Nada foi tocado nessas worktrees. Ao retomar: refazer o Passo 0 inteiro (repo, 8 worktrees limpas e nas branches certas, pistas idle, sem locks, alvos sem `///`) e pedir NOVA confirmação do usuário com todos os campos preenchidos.

## M10b2 (bloco A) — limpeza, doctor por pista, regra --output e EOL (offline, CLIs falsas, zero cota)

Pendências tratadas: 26, 29, 10, 13, 14, 15, 43, 25, 24 (e a flag `--plan-diff`). Zero chamadas reais; nenhuma worktree tocada. Testes novos: 58 (`test/unit/m10b2-units`, `test/unit/m10b2-itens`, `test/integration/m10b2`); 42 deles falham no código anterior (o resto são controles e funções puras). Testes antigos da allow-list foram atualizados para o novo formato.

**Feito**
- **A-1 (26):** a mensagem final do dry-run não imprime mais o caminho de `summary.md`. Decisão: NÃO imprimir (o dry-run não executa pipeline, não há o que resumir; gerar um resumo vazio criaria um arquivo sem informação e mais ruído). Execuções reais continuam com o caminho.
- **A-2 (29, 10):** dry-run já gravava `dryRun: true`; `status` (texto e `--json`) esconde esses registros com aviso da quantidade, `status --all` mostra. Novo `orchestra prune`: prévia por padrão, `--apply` apaga; retenção `retention.dryRunDays` (7) e `retention.safetyPatchDays` (30), com `--dry-run-days`/`--patch-days`. Proteções: nunca tarefa não terminal (`blocked`/`needs_user` incluídos), nem tarefa que segura pista, nem link simbólico, nem caminho real fora de `runs/`; revalidação imediata antes de apagar; registro em `prune.log`.
- **A-3 (13, 14):** `doctor --lane` verifica só binário e worktrees da pista pedida (teste: com a worktree da oposta AUSENTE, `--lane claude` não acusa nada e sem `--lane` acusa erro). `lane status` sem argumento continua mostrando as duas pistas (testado); com pista, lê só ela.
- **A-4 (15, 43):** removido o laço duplicado de avisos em `core/visao.ts`; `arquivosPrevistosOriginais` guarda a caixa original (o evento `plan_diff_mismatch` e o aviso usam o original).
- **A-5 (25):** whitelist estática recusa `--out…`; allow-list efetiva do Claude com `diff`/`log` em formas exatas (sem curinga) + `deny` de `--output`; validador atualizado. Testes de negação cobrem `--output file`, `--output=file`, abreviações e posições (`diff --stat --output=…`, `log -p --output …`), com um repositório descartável provando que o arquivo não é criado.
- **A-6 (24):** handoff do Developer manda preservar o EOL; `eol_mismatch` (aviso, sem bloquear; `pipeline.eolCheck`) quando linhas adicionadas usam EOL diferente do resto do arquivo. Limites documentados em `docs/01`.
- **A-7:** `--plan-diff warn|block|off` em `run` e `queue add`; persistido, preservado no `resume`, mostrado no resumo.

**Decisões**
- Allow-list exata para `diff`/`log` (em vez de prefixo + `deny`): um `deny` por prefixo não cobre `--output` depois de outra opção; a forma exata elimina a classe inteira. Custo: formas fora da lista são negadas.
- `prune` só trata `dry-run` e `safety`; `blocked`/`needs_user` ficam protegidos mesmo velhos (podem ser retomados).
- `lane status` sem argumento mantém as duas pistas (a pendência 14 vira documentação + teste).

**Pendências novas (para o M10c)**
- (44, média) Validar em produção que a CLI do Claude casa as regras EXATAS de `git diff`/`git log` como o esperado (a avaliação dos testes é aproximada): na primeira execução real do bloco B, conferir 0 negações nos comandos das formas do handoff.
- (45, baixa) Com `core.autocrlf` ligado, linhas que o git considera inalteradas depois da normalização escapam da detecção de EOL (limite documentado).
- (46, baixa) `prune` não toca em `safety/` de tarefas `blocked`/`needs_user`; podem acumular até o usuário resolvê-las (`resume`/`cancel`).

**Não tocadas (conforme combinado):** 9, 23, 28, 5, 33, 42 (M10c / limitações documentadas).

## M10b2 (bloco B) — execução de aceite real com validação full e plano × diff (13/11/2026)

Execução paralela real, uma tarefa por pista, mesma tarefa de documentação XML em uma classe de domínio do backend por pista; as 8 worktrees estavam limpas antes e depois; pistas idle; sem locks. Confirmação do usuário (nenhum agente nem edição tocando as worktrees; cota liberada) registrada fora do repo. Retomado depois do achado operacional acima, com Passo 0 refeito.

**Flags:** pista Claude: `--tier 2 --validation full --plan-diff block` (texto sem a frase sobre limitar a validação a `dotnet build`); pista Antigravity: `--tier 1 --validation build-only --plan-diff block`; ambas com `--max-calls 8 --max-tier claude=2,antigravity=1` (provado por código: `lerFlagsDeLimite` devolve `maxCalls {claude 8, antigravity 8}` e `maxTier {claude 2, antigravity 1}`).

**B-0 (pendência 44):** 1 chamada real do Haiku (US$ 0,0095, 11 s), mesmo `--settings` do Tester em modo full: `git status --porcelain`, `git diff --stat` e `git log --oneline -5` EXECUTADOS, 0 negações, worktree limpa depois. Validada para as formas do handoff. Efeito colateral documentado e NÃO testado: `git diff --stat -- <arquivo>` continua negado.

**Resultado (UTC):** as duas tarefas terminaram em `done`, 0 negações, 0 escaladas, 0 `repeated_failure`, 0 `plan_diff_mismatch`/`plan_diff_skipped`/`eol_mismatch`, `plan_ready` com `arquivos: 1` nas duas (a pendência 39 está corrigida).

| Pista | Modelo | Chamadas | Início → fim | Duração |
|---|---|---|---|---|
| claude | haiku (tier 2) | 4 (planner 30,1 s; developer 434,7 s; reviewer 16,7 s; tester 161,0 s) | 21:52:52 → 22:03:36 | 10 min 44 s, US$ 0,061 |
| antigravity | flash, esforço low (tier 1) | 4 (planner 24,6 s; developer 272,5 s; reviewer 40,5 s; tester 33,1 s) | 21:52:51 → 21:59:04 | 6 min 13 s |

Sobreposição das chamadas das duas pistas: ≈ 370 s (toda a duração da pista Antigravity ficou dentro da janela da Claude). Chamadas reais do dia: claude 5 (1 do B-0 + 4), agy 4. A guarda cruzada alternou entre ativa e desligada (pista oposta ocupada), como projetado: o aviso aparece no `status`.

**Revisão (B-4, só leitura):** `git diff --stat` por pista: Claude +6/−0 em 1 arquivo; Antigravity +85/−0 em 1 arquivo (as linhas adicionadas são `///` e linhas em branco; 0 outras); `git diff --check` limpo; `dotnet build` pós-execução (saída crua) 0 erros e 12 avisos de pacotes (NU1701, NU1608, NU1902) nas duas; só os dois arquivos alvo mudaram (retrato antes × depois das 8 worktrees); EOL: arquivos 100% CRLF, nenhum `eol_mismatch`. Varredura de pastas sem sufixo e da pista oposta: 0 referências em saídas, relatórios e eventos; só aparecem nas regras `deny` dos `settings.json` e nas listas de pastas proibidas dos handoffs (esperado).

**O que o Tester Claude fez (modo full):** `dotnet build` OK; `dotnet test`: 191 aprovados no projeto menor e 2525 aprovados com 5 falhas no projeto de aplicação, todas em outros módulos; aplicou a regra literal do critério "sem falhas novas atribuíveis aos arquivos alterados" (o diff só tem comentários XML; nenhuma falha cita os arquivos alterados) e aprovou, com a ressalva explícita de que NÃO rodou a linha de base sem a mudança (proibido: exigiria `stash`/`checkout`). O Reviewer pediu que o orquestrador confirmasse as falhas como pré-existentes.

**Pendência 40 (regra literal do A-2): VALIDADA em produção.** Falhas em outros módulos + critério "atribuível": o Tester aprovou citando a regra e a ressalva, sem reprovar nem afrouxar. **Pendência 44: VALIDADA** (B-0 + 0 negações no run real).

**Achados novos**
- (47, média) A conclusão "falhas pré-existentes" do Tester em `full` é por inferência (sem linha de base): se uma mudança de código real quebrar um teste de outro módulo, o critério literal não distingue. Mitigação possível (M10c/Fase 2): o orquestrador registrar a linha de base de falhas da suíte por worktree antes do Developer, somente leitura/idempotente.
- (48, baixa) Duração do Developer Claude (Haiku) de 434,7 s para +6 linhas, bem acima do Flash (272,5 s), com as duas pistas e o antivírus ativos; sem erro nem reentrada. Informativo.

**Limpeza (autorização única do usuário):** patches salvos em pasta de backup fora de qualquer repo e SOMENTE os dois arquivos alvo restaurados com `git restore -- <arquivo>`; `lane release` nas duas pistas; 8 worktrees limpas, pistas idle, sem locks.

**Limitações mantidas:** 23 (recomendação, não imposição, de `build-only` no agy), 28, 5, 33, 42, 45, 46 e 9 (ver acima).

## M10c — documentação, revisão de segurança e limpeza para publicação (offline, zero cota)

**Feito**
- **Documentação:** `README.md` na raiz (visão geral, requisitos, instalação, primeiros passos); `docs/06-guia-de-uso.md` (instalação, workspace e worktrees, `doctor [--lane]`, `run`/`queue` com todas as flags — `--dry-run`, `--tier`, `--repos`, `--authorize`, `--max-calls`, `--max-tier`, `--validation`, `--plan-diff`, `--wait` —, `status/logs/lane`, recuperação, `prune`, primeira tarefa passo a passo); índice em `docs/README.md`.
- **Revisão de segurança (leitura de código):** `docs/07-seguranca.md` com o modelo de ameaça, as 8 camadas (isolamento por worktree, allow/deny do Claude, scope guard, guarda cruzada, whitelist estática de git, disjuntor/quebra-loop/tetos, plano × diff, locks/estado), a regra de que a pasta sem sufixo não é monitorada e a seção "Limitações conhecidas" (23, 28, 33, 5, 42, 45, 46, 9 e 47). Conferido: processos sem shell, prompt por stdin, `ANTHROPIC_API_KEY` removida, caminhos com metacaracteres recusados na allow-list, `npm audit --omit=dev` com 0 vulnerabilidades. Nenhum defeito novo de código encontrado nesta leitura.
- **Limpeza para publicação:** o exemplo do projeto de origem virou `examples/monorepo-dotnet-angular` com nomes genéricos (`acme-api`, `acme-web`, `acme-portal`, `acme-worker/Acme.Worker`, raiz `C:/work/exemplo`); todas as referências ao projeto de origem em docs, scripts, fixtures e testes foram generalizadas. Varredura da árvore: 0 ocorrências de nome do projeto de origem, nomes de arquivos/classes do projeto, e-mails reais, caminhos locais de usuário, UUIDs reais (as fixtures já usam IDs fictícios), nomes de plugins ou IDs de sessão. E-mails restantes: só `*@example.invalid` de testes.

**Achado de publicação (pendência 49, ALTA para publicar; não afeta o uso privado):** o **histórico** git (26 commits) ainda contém o nome do projeto de origem em 12 commits (versões antigas dos docs e do exemplo) e os metadados de autoria usam o nome e o e-mail pessoais. A árvore atual está limpa, mas publicar este repositório com o histórico atual expõe esses dados. Reescrever histórico exige `force` (proibido sem autorização do dono). Caminho recomendado ao publicar: criar um repositório novo a partir de um **snapshot** da árvore (um único commit inicial, com e-mail de autoria `noreply`), mantendo este repositório privado como arquivo. O repositório continua PRIVADO e `package.json` com `private: true`.

## Consolidação do reteste de aceite (docs)

Os dados completos do aceite do M10b2 bloco B (resultado do `dotnet test` por projeto e como o Tester aplicou o critério "sem falha atribuível"), a validação das pendências 39, 40 e 44, as pendências 47, 48 e 49 (causa, severidade e recomendação para a 49: snapshot em repositório novo, sem reescrever o histórico), a **lista final de pendências abertas** e a **contagem total de chamadas reais da Fase 1** (Claude 53, Antigravity 46, total 99) estão em `docs/probe-results/RESUMO.md` §17. As seções "M10b2 (bloco B)" e "M10c" acima trazem os tempos por papel, a sobreposição (~370 s), o custo e as chamadas por pista e modelo.

## Docs: README com modo de uso explícito (offline, zero cota)

- **README.md** reescrito para quem nunca viu o projeto (o que é, requisitos reais, instalação, preparo do workspace com `git worktree add`, config comentado, primeira tarefa passo a passo, tabela de flags com padrão e uso, duas pistas em paralelo, tabela de estados/motivos e recuperação, segurança e limitações, índice e testes). `docs/06-guia-de-uso.md` realinhado, com glossário. Novo `docs/08-referencia-cli.md`, GERADO do `--help` real (`scripts/gerar-referencia-cli.mjs`, `src/cli/referencia.ts`).
- **Teste** `test/unit/readme-comandos.test.ts`: falha se um comando ou flag citado nos blocos de código do README/guia, ou na tabela de flags, não existir no CLI, ou se `docs/08` divergir do `--help` atual (controle negativo conferido).
- **Validação ponta a ponta** (workspace temporário, CLIs falsas, PowerShell): `init` → `doctor` (+ `--lane`) → `run --dry-run` → `run` → `status` → `lane status` → `logs` → diff/commit na worktree → `lane release` → `resume`; mais `queue add/list/start --drain` e `prune`.
- **Divergências encontradas e corrigidas:** (1) PowerShell: `--max-tier claude=2,antigravity=1` sem aspas vira dois argumentos (`too many arguments`): README e guia agora usam aspas. (2) `doctor` falhava com `spawn EINVAL` para CLI instalada como shim `.cmd` (as chamadas reais já funcionavam): `versaoDoBinario` agora usa `buildCommand`; teste `test/unit/doctor-shim.test.ts` (falha no código anterior). (3) A mensagem de tarefa estacionada dizia "Libere-a", mas `lane release` NÃO limpa a worktree suja (D10): agora manda commitar ou descartar; teste `test/unit/mensagens-run.test.ts`. (4) Guias antigos davam a entender que `lane release` era necessário depois de um `done`: a pista já fica livre; o que bloqueia a próxima tarefa é worktree suja. (5) A guarda cruzada e a checagem de branch são opt-in (`access.crossLaneGuard`, `laneBranches`) e o `init`/exemplo não as ligavam: agora ligam; `07-seguranca.md` informa. (6) Em PowerShell 5.1, `type summary.md` mostra acentos quebrados (UTF-8 sem BOM): a doc usa `Get-Content -Encoding utf8`.
- **Não executado nesta validação:** `npm link` (altera o ambiente global; a forma está documentada) e execução da pista Antigravity via CLI falsa (o `agy` recebe o prompt por argumento e shims `.cmd` recusam quebras de linha; a pista Antigravity é coberta pelos testes de integração, que chamam o `fake-agy` direto).

## Atualização da Escada de Modelos (7 Níveis)

- **Nova ordem de escalada (tiers 1 a 7):**
  1. Claude Code — Claude Haiku 5.5 (`claude-haiku-5-5`)
  2. Antigravity — Gemini 3.8 Flash (`gemini-3.8-flash`, esforço low/high; classificador)
  3. Antigravity — Claude Sonnet 5.5 (`claude-sonnet-5-5`, fallback de cota para Claude Code)
  4. Antigravity — Gemini 4 Hydrogen (`gemini-4-hydrogen`, esforço medium/high)
  5. Claude Code — Claude Sonnet 5.5 (`claude-sonnet-5-5`)
  6. Antigravity — Gemini 4 Argon (`gemini-4-argon`, esforço medium/high)
  7. Claude Code — Claude Opus 5.5 (`claude-opus-5-5`)
- **Impactos e ajustes de código:**
  - `config/defaults.json`: escada padrão atualizada para os 7 tiers.
  - `src/config/schema.ts` e `src/config/semantic.ts`: intervalo de tier expandido para 1 a 7 e validação semântica atualizada para exatamente 7 degraus.
  - `src/core/classifier.ts`: schema e prompt do classificador atualizados para 7 tiers.
  - `src/core/run.ts`, `src/cli/commands/run.ts`, `queue.ts` e `classify.ts`: validações de `--tier` e `--max-tier` ampliadas para 1–7.
  - Testes unitários e de integração (`router.test.ts`, `pipeline.test.ts`, `config-validation.test.ts`, etc.) e documentações (`README.md`, `00`, `01`, `02`, `06`, `08`) totalmente atualizados e validados.
