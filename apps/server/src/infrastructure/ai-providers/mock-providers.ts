import { registerAiProvider } from './index.js';
import { mockOpenAiProvider } from './mock-openai.js';
import { mockDifyProvider } from './mock-dify.js';

export function registerMockAiProviders() {
  registerAiProvider(mockOpenAiProvider);
  registerAiProvider(mockDifyProvider);
}
