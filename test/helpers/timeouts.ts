import { vi } from 'vitest';

/**
 * Timeouts EXPLÍCITOS por arquivo de teste lento (pendência 30): o padrão global (5 s de teste, 10 s de hook) continua
 * valendo para os testes rápidos; cada arquivo que cria repositórios git ou dispara processos declara o perfil de que
 * precisa, com folga para a máquina sob carga (compilações em paralelo, antivírus).
 *
 * - `git`: poucos comandos de git/arquivos por teste (criar repos nos hooks leva segundos sob carga);
 * - `lento`: CLIs falsas e pipelines de poucas chamadas;
 * - `muitoLento`: cenários com várias iterações, scheduler e esperas.
 */
export const PERFIS_DE_TIMEOUT = {
  git: { testTimeout: 30_000, hookTimeout: 60_000 },
  lento: { testTimeout: 90_000, hookTimeout: 60_000 },
  muitoLento: { testTimeout: 120_000, hookTimeout: 60_000 },
} as const;

export type PerfilDeTimeout = keyof typeof PERFIS_DE_TIMEOUT;

/** Declara o perfil de timeouts do arquivo de teste (chamar no topo, depois dos imports). */
export function usarTimeouts(perfil: PerfilDeTimeout): void {
  vi.setConfig(PERFIS_DE_TIMEOUT[perfil]);
}
