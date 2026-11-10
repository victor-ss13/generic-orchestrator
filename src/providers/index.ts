import type { ResolvedConfig } from '../config/load.js';
import { compilarPadroes } from './padroes.js';
import { criarProviderAgy } from './agy.js';
import { criarProviderClaude } from './claude.js';
import type { Provider, ProviderId } from './provider.js';

/** Um provider por ferramenta, com o binário vindo da config (permite CLIs falsas nos testes). */
export function criarProviders(cfg: Pick<ResolvedConfig, 'bins' | 'errorPatterns'>): Record<ProviderId, Provider> {
  return {
    claude: criarProviderClaude(cfg.bins.claude, [], compilarPadroes(cfg.errorPatterns.claude)),
    antigravity: criarProviderAgy(cfg.bins.agy, [], compilarPadroes(cfg.errorPatterns.antigravity)),
  };
}
