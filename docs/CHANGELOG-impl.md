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

**Fechamento:** M0 encerrado. Próximo: M1.
