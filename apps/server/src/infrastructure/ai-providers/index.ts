import type { AiProvider } from './types.js';

const providers = new Map<string, AiProvider>();

export function registerAiProvider(provider: AiProvider) {
  providers.set(provider.name, provider);
}

export function getAiProvider(provider: string) {
  return providers.get(provider);
}
