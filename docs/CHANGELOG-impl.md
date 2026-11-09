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

- **O repositório deve ser criado como PRIVADO.** Antes de qualquer publicação (público ou compartilhado), remover ou generalizar `examples/genial-clin/` (criado no M2) e as referências ao produto GenialClin em `docs/00` (ex.: nomes de repos e o contexto do workspace). O núcleo é genérico (D4); só os exemplos e o contexto do autor são específicos.

**Próximo:** M2 (config e validação).
