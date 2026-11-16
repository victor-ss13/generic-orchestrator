import type { Command } from 'commander';
import { codigoDeSaida, executarRun, lerFlagPlanDiff, lerFlagsDeLimite, lerFlagValidacao, mensagemFinal, UsoInvalido } from '../../core/run.js';
import { criarProviders } from '../../providers/index.js';
import { carregarConfig } from '../carregar.js';

/** "a,b" vira ["a","b"] (sem itens vazios). */
export function listaCsv(valor: string | undefined): string[] | undefined {
  if (valor === undefined) return undefined;
  return valor
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function registerRun(program: Command): void {
  program
    .command('run')
    .description('Classifica, roteia e executa o pipeline de uma tarefa (Planner, Developer, Reviewer, Tester)')
    .argument('<descricao>', 'descrição da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--tier <n>', 'força o tier (1–7), sem chamar o classificador')
    .option('--authorize <repos>', 'repos compartilhados liberados nesta tarefa, separados por vírgula')
    .option('--repos <repos>', 'repos lógicos envolvidos (sobrescreve a classificação), separados por vírgula')
    .option('--dry-run', 'grava os handoffs de cada papel sem chamar nenhuma CLI (nem o classificador; usa --tier ou o tier padrão)')
    .option('--classify', 'com --dry-run: faz a classificação REAL (uma chamada ao classificador, gasta cota); sem --dry-run é ignorada')
    .option('--wait', 'espera a pista (ou o lock) ficar livre em vez de estacionar a tarefa')
    .option('--max-calls <n|ferramenta=n,...>', 'teto de chamadas reais neste run (ex.: 8 ou claude=8,antigravity=4); ao atingir, para com needs_user: call_cap')
    .option('--max-tier <n|pista=n,...>', 'teto de tier neste run (ex.: 2 ou claude=2,antigravity=1); acima dele, para com needs_user: tier_ceiling')
    .option('--validation <modo>', 'modo de validação: build-only (nega dotnet test na pista Claude; só recomendação no agy) ou full (padrão)')
    .option('--plan-diff <modo>', 'plano × diff neste run: warn, block ou off (sobrepõe pipeline.planDiffCheck)')
    .action(
      async (
        descricao: string,
        opts: { workspace?: string; tier?: string; authorize?: string; repos?: string; dryRun?: boolean; classify?: boolean; wait?: boolean; maxCalls?: string; maxTier?: string; validation?: string; planDiff?: string },
      ) => {
        const cfg = await carregarConfig(opts.workspace);
        if (!cfg) return;
        const ac = new AbortController();
        process.once('SIGINT', () => ac.abort());
        try {
          const authorize = listaCsv(opts.authorize);
          const repos = listaCsv(opts.repos);
          const t = await executarRun(
            cfg,
            {
              descricao,
              ...(opts.tier !== undefined ? { tier: Number(opts.tier) } : {}),
              ...(authorize ? { authorize } : {}),
              ...(repos ? { repos } : {}),
              ...(opts.dryRun ? { dryRun: true } : {}),
              ...(opts.dryRun && opts.classify ? { classify: true } : {}),
              ...(opts.wait ? { wait: true } : {}),
              ...lerFlagsDeLimite(opts.maxCalls, opts.maxTier),
              ...(opts.validation !== undefined ? { validacao: lerFlagValidacao(opts.validation)! } : {}),
              ...(opts.planDiff !== undefined ? { planDiff: lerFlagPlanDiff(opts.planDiff)! } : {}),
            },
            { providers: criarProviders(cfg), signal: ac.signal },
          );
          process.stdout.write(mensagemFinal(t, cfg).join('\n') + '\n');
          process.exitCode = codigoDeSaida(t);
        } catch (e) {
          if (e instanceof UsoInvalido) {
            process.stderr.write(`${e.message}\n`);
            process.exitCode = 1;
            return;
          }
          throw e;
        }
      },
    );
}
