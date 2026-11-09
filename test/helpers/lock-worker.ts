// Processo auxiliar para o teste de disputa de lock entre processos.
// Uso: node --import tsx test/helpers/lock-worker.ts <stateDir> <nome> <segurarMs>
// Imprime OK se adquiriu (e segura o lock pelo tempo indicado) ou BUSY se outro processo tinha o lock.
import { adquirirLock, liberarLock } from '../../src/core/locks.js';

const [stateDir, nome, segurarMs] = process.argv.slice(2);
if (!stateDir || !nome) {
  console.error('uso: lock-worker <stateDir> <nome> <segurarMs>');
  process.exit(2);
}

const r = await adquirirLock(stateDir, nome, {});
if (r.ok) {
  console.log('OK');
  await new Promise((res) => setTimeout(res, Number(segurarMs ?? '1500')));
  await liberarLock(stateDir, nome);
} else {
  console.log('BUSY');
}
