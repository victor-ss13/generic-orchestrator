// Gera docs/08-referencia-cli.md a partir do CLI compilado (dist/). Uso: npm run build && node scripts/gerar-referencia-cli.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createProgram } from '../dist/cli/program.js';
import { gerarReferenciaCli } from '../dist/cli/referencia.js';

const destino = fileURLToPath(new URL('../docs/08-referencia-cli.md', import.meta.url));
writeFileSync(destino, gerarReferenciaCli(createProgram()), 'utf8');
console.log('escrito:', destino);
