import type { AiProvider } from './types.js';

export const mockOpenAiProvider: AiProvider = {
  name: 'mock-openai',
  capabilities: {
    taskTypes: ['frame-analysis', 'storyboard'],
  },
  async generate() {
    const providerRequestId = `req_mock-openai_${Date.now()}`;
    return {
      status: 'succeeded' as const,
      outputReferences: {
        storyboardId: 'mock-storyboard',
        videoAssetId: 'mock-video-asset',
      },
      providerRequestId,
      costAmountNumber: 0.01,
      costCurrency: 'CNY',
      rawResponse: {
        provider: 'mock-openai',
        deterministic: true,
      },
    };
  },
};

