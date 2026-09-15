import type { AiProvider } from './types.js';

export const mockDifyProvider: AiProvider = {
  name: 'mock-dify',
  capabilities: {
    taskTypes: ['product-video', 'batch-fission'],
  },
  async generate() {
    const providerRequestId = `req_mock-dify_${Date.now()}`;
    return {
      status: 'succeeded' as const,
      outputReferences: {
        storyboardId: 'mock-storyboard',
        videoAssetId: 'mock-video-asset',
      },
      providerRequestId,
      costAmountNumber: 0,
      costCurrency: 'CNY',
      rawResponse: {
        provider: 'mock-dify',
        deterministic: true,
      },
    };
  },
};

