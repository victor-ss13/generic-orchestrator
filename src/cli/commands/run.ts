import type { Command } from 'commander';
import { codigoDeSaida, executarRun, mensagemFinal, UsoInvalido } from '../../core/run.js';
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
    .option('--tier <n>', 'força o tier (1–6), sem chamar o classificador')
    .option('--authorize <repos>', 'repos compartilhados liberados nesta tarefa, separados por vírgula')
    .option('--repos <repos>', 'repos lógicos envolvidos (sobrescreve a classificação), separados por vírgula')
    .option('--dry-run', 'grava os handoffs de cada papel sem chamar nenhuma CLI (nem o classificador; usa --tier ou o tier padrão)')
    .option('--classify', 'com --dry-run: faz a classificação REAL (uma chamada ao classificador, gasta cota); sem --dry-run é ignorada')
    .option('--wait', 'espera a pista (ou o lock) ficar livre em vez de estacionar a tarefa')
    .action(
      async (
        descricao: string,
        opts: { workspace?: string; tier?: string; authorize?: string; repos?: string; dryRun?: boolean; classify?: boolean; wait?: boolean },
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
