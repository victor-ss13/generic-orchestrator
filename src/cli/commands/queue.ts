import type { Command } from 'commander';
import { lerFlagPlanDiff, lerFlagsDeLimite, lerFlagValidacao, UsoInvalido } from '../../core/run.js';
import { adicionarNaFila, cancelarTarefa, pedirParada, Scheduler } from '../../core/scheduler.js';
import { linhasFila } from '../../core/visao.js';
import { criarProviders } from '../../providers/index.js';
import { carregarConfig } from '../carregar.js';
import { listaCsv } from './run.js';

interface Base {
  workspace?: string;
}

export function registerQueue(program: Command): void {
  const queue = program.command('queue').description('Fila de tarefas e despacho em duas pistas');

  queue
    .command('add')
    .description('adiciona uma tarefa à fila (o scheduler classifica e despacha)')
    .argument('<descricao>', 'descrição da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--tier <n>', 'força o tier (1–6), sem chamar o classificador')
    .option('--authorize <repos>', 'repos compartilhados liberados nesta tarefa, separados por vírgula')
    .option('--repos <repos>', 'repos lógicos envolvidos (sobrescreve a classificação), separados por vírgula')
    .option('--max-calls <n|ferramenta=n,...>', 'teto de chamadas reais desta tarefa (ex.: 8 ou claude=8,antigravity=4)')
    .option('--max-tier <n|pista=n,...>', 'teto de tier desta tarefa (ex.: 2 ou claude=2,antigravity=1)')
    .option('--validation <modo>', 'modo de validação desta tarefa: build-only ou full (padrão)')
    .option('--plan-diff <modo>', 'plano × diff desta tarefa: warn, block ou off (sobrepõe pipeline.planDiffCheck)')
    .action(async (descricao: string, opts: Base & { tier?: string; authorize?: string; repos?: string; maxCalls?: string; maxTier?: string; validation?: string; planDiff?: string }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      try {
        const authorize = listaCsv(opts.authorize);
        const repos = listaCsv(opts.repos);
        const t = await adicionarNaFila(cfg, {
          descricao,
          ...(opts.tier !== undefined ? { tier: Number(opts.tier) } : {}),
          ...(authorize ? { authorize } : {}),
          ...(repos ? { repos } : {}),
          ...lerFlagsDeLimite(opts.maxCalls, opts.maxTier),
          ...(opts.validation !== undefined ? { validacao: lerFlagValidacao(opts.validation)! } : {}),
          ...(opts.planDiff !== undefined ? { planDiff: lerFlagPlanDiff(opts.planDiff)! } : {}),
        });
        process.stdout.write(`Tarefa ${t.id} adicionada à fila. Rode "orchestra queue start" para despachar.\n`);
      } catch (e) {
        if (!(e instanceof UsoInvalido)) throw e;
        process.stderr.write(`${e.message}\n`);
        process.exitCode = 1;
      }
    });

  queue
    .command('list')
    .description('lista a fila (com o motivo da espera)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (opts: Base) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      process.stdout.write((await linhasFila(cfg)).join('\n') + '\n');
    });

  queue
    .command('start')
    .description('inicia o despacho (processo em primeiro plano; Ctrl+C encerra com segurança)')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .option('--drain', 'termina sozinho quando a fila esvaziar e nada estiver rodando')
    .option('--interval <ms>', 'intervalo entre rodadas de despacho (padrão 1000)')
    .action(async (opts: Base & { drain?: boolean; interval?: string }) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const sch = new Scheduler({
        cfg,
        deps: { providers: criarProviders(cfg) },
        ...(opts.drain ? { drenar: true } : {}),
        ...(opts.interval ? { intervaloMs: Number(opts.interval) } : {}),
      });
      let sinais = 0;
      const aoSinal = (): void => {
        // 1º sinal: encerramento limpo. 2º: o comportamento padrão do Node (sair já) volta a valer.
        if (++sinais === 1) {
          process.stderr.write('Encerrando com segurança: tarefas em andamento viram needs_user (interrupted)...\n');
          void sch.shutdown();
          process.once('SIGINT', () => process.exit(130));
        }
      };
      process.once('SIGINT', aoSinal);
      process.once('SIGTERM', aoSinal);
      try {
        process.stdout.write('Scheduler iniciado. Acompanhe com "orchestra status" e "orchestra logs <id> --follow".\n');
        await sch.executar();
        process.stdout.write('Scheduler encerrado.\n');
      } catch (e) {
        if (!(e instanceof UsoInvalido)) throw e;
        process.stderr.write(`${e.message}\n`);
        process.exitCode = 1;
      }
    });

  queue
    .command('stop')
    .description('pede ao scheduler em execução que encerre com segurança')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (opts: Base) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      const ok = await pedirParada(cfg);
      process.stdout.write(ok ? 'Pedido de parada enviado; o scheduler encerra na próxima rodada.\n' : 'Nenhum scheduler ativo neste workspace.\n');
    });

  queue
    .command('cancel')
    .description('cancela uma tarefa que não está em execução')
    .argument('<id>', 'id da tarefa')
    .option('--workspace <dir>', 'pasta do workspace (padrão: diretório atual)')
    .action(async (id: string, opts: Base) => {
      const cfg = await carregarConfig(opts.workspace);
      if (!cfg) return;
      try {
        const t = await cancelarTarefa(cfg, id);
        process.stdout.write(`Tarefa ${t.id} cancelada. A worktree não foi tocada; se precisar, "orchestra lane release".\n`);
      } catch (e) {
        if (!(e instanceof UsoInvalido)) throw e;
        process.stderr.write(`${e.message}\n`);
        process.exitCode = 1;
      }
    });
}
