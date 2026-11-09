import type { Command } from 'commander';
import { stub } from '../stub.js';

export function registerQueue(program: Command): void {
  const queue = program.command('queue').description('Fila de tarefas e despacho em duas pistas');
  const subcommands: Array<[string, string]> = [
    ['add', 'adiciona uma tarefa à fila'],
    ['list', 'lista a fila'],
    ['start', 'inicia o despacho (processo em primeiro plano)'],
    ['stop', 'para o despacho'],
    ['cancel', 'cancela uma tarefa'],
  ];
  for (const [name, description] of subcommands) {
    const sub = queue.command(name).description(description);
    if (name === 'cancel') sub.argument('<id>', 'id da tarefa');
    stub(sub, 'M8');
  }
}
