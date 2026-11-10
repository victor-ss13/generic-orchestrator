// Processo auxiliar do teste de estresse do lock (pendência 8).
// Uso: node --import tsx test/helpers/lock-stress-worker.ts <stateDir> <nome> <iteracoes> <idDoWorker>
// Cada iteração tenta adquirir o lock; quem consegue entra numa seção crítica protegida por um marcador
// (criado com `wx`: se já existir, a exclusão mútua falhou). Entre as tentativas, lê o arquivo do lock CRU,
// como um leitor concorrente, e conta qualquer leitura vazia/parcial. Imprime um JSON com os contadores.
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { adquirirLock, lerLock, liberarLock, nomeArquivoLock } from '../../src/core/locks.js';

const [stateDir, nome, iteracoesTxt, id] = process.argv.slice(2);
if (!stateDir || !nome || !iteracoesTxt || !id) {
  console.error('uso: lock-stress-worker <stateDir> <nome> <iteracoes> <id>');
  process.exit(2);
}

const caminho = join(stateDir, 'locks', nomeArquivoLock(nome));
const marcador = join(stateDir, 'secao-critica.marcador');
await mkdir(join(stateDir, 'locks'), { recursive: true });

const contadores = { adquiridos: 0, ocupados: 0, violacoesExclusao: 0, leiturasCruas: 0, leiturasInvalidas: 0, lerLockInvalidos: 0, erros: [] as string[] };
const dorme = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (let i = 0; i < Number(iteracoesTxt); i++) {
  try {
  const r = await adquirirLock(stateDir, nome, { taskId: `w${id}-${i}` });
  if (r.ok) {
    contadores.adquiridos++;
    try {
      await writeFile(marcador, id, { flag: 'wx' });
    } catch {
      contadores.violacoesExclusao++;
    }
    await dorme(2);
    await unlink(marcador).catch(() => undefined);
    await liberarLock(stateDir, nome);
  } else {
    contadores.ocupados++;
    if (r.dono.pid === 0) contadores.lerLockInvalidos++; // dono sintético = arquivo ilegível
  }

  // leitor concorrente: leitura crua; o arquivo pode sumir (ENOENT é normal), mas nunca pode estar vazio/parcial
  for (let k = 0; k < 3; k++) {
    try {
      const texto = await readFile(caminho, 'utf8');
      contadores.leiturasCruas++;
      try {
        const l = JSON.parse(texto) as { pid?: number };
        if (typeof l.pid !== 'number') contadores.leiturasInvalidas++;
      } catch {
        contadores.leiturasInvalidas++;
      }
    } catch {
      // ENOENT: liberado entre a checagem e a leitura
    }
    await lerLock(stateDir, nome);
  }
  } catch (e) {
    contadores.erros.push((e as Error).message.slice(0, 200));
  }
}
console.log(JSON.stringify(contadores));
