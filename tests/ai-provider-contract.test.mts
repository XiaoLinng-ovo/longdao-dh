import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mockOpenAiProvider } from '../apps/server/src/infrastructure/ai-providers/mock-openai.ts';
import { mockDifyProvider } from '../apps/server/src/infrastructure/ai-providers/mock-dify.ts';
import { registerAiProvider, getAiProvider } from '../apps/server/src/infrastructure/ai-providers/index.ts';
import { registerMockAiProviders } from '../apps/server/src/infrastructure/ai-providers/mock-providers.ts';
import type { AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

test('mockOpenAiProvider and mockDifyProvider declare non-empty task type capabilities', () => {
  assert.ok(Array.isArray(mockOpenAiProvider.capabilities.taskTypes));
  assert.ok(mockOpenAiProvider.capabilities.taskTypes.length > 0);
  assert.ok(mockOpenAiProvider.capabilities.taskTypes.includes('frame-analysis'));
  assert.ok(mockOpenAiProvider.capabilities.taskTypes.includes('storyboard'));

  assert.ok(Array.isArray(mockDifyProvider.capabilities.taskTypes));
  assert.ok(mockDifyProvider.capabilities.taskTypes.length > 0);
  assert.ok(mockDifyProvider.capabilities.taskTypes.includes('product-video'));
  assert.ok(mockDifyProvider.capabilities.taskTypes.includes('batch-fission'));
});

test('mockOpenAiProvider.generate returns a fully populated succeeded result', async () => {
  const result = await mockOpenAiProvider.generate({
    workspaceId: 'ws-1',
    taskId: 'task-1',
    taskType: 'frame-analysis',
    provider: 'mock-openai',
    model: 'mock',
    inputReferences: {},
    parameters: {},
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(typeof result.outputReferences, 'object');
  assert.ok(result.outputReferences !== null);
  assert.ok(Object.keys(result.outputReferences!).length > 0);
  assert.equal(typeof result.providerRequestId, 'string');
  assert.ok(result.providerRequestId!.length > 0);
  assert.equal(typeof result.costAmountNumber, 'number');
  assert.equal(result.costCurrency, 'CNY');
});

test('mockDifyProvider.generate returns a succeeded result with a provider request id', async () => {
  const result = await mockDifyProvider.generate({
    workspaceId: 'ws-2',
    taskId: 'task-2',
    taskType: 'product-video',
    provider: 'mock-dify',
    model: 'mock',
    inputReferences: {},
    parameters: {},
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(typeof result.providerRequestId, 'string');
  assert.ok(result.providerRequestId!.length > 0);
});

test('a failing AiProvider returns status failed with metadata errorCode', async () => {
  const failingProvider = {
    name: 'failing-provider',
    capabilities: {
      taskTypes: ['frame-analysis'],
    },
    async generate(_inputs: Parameters<AiProvider['generate']>[0]) {
      return {
        status: 'failed' as const,
        metadata: { errorCode: 'X' },
      };
    },
  } satisfies AiProvider;

  const result = await failingProvider.generate({
    workspaceId: 'ws-3',
    taskId: 'task-3',
    taskType: 'frame-analysis',
    provider: 'failing-provider',
    model: 'mock',
    inputReferences: {},
    parameters: {},
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.metadata?.errorCode, 'X');
});

test('registerAiProvider/getAiProvider round-trips the same instance and misses unknown names', () => {
  const customProvider: AiProvider = {
    name: 'custom-provider',
    capabilities: {
      taskTypes: ['batch-fission'],
    },
    async generate() {
      return { status: 'succeeded' as const };
    },
  };

  registerAiProvider(customProvider);
  assert.equal(getAiProvider('custom-provider'), customProvider);
  assert.equal(getAiProvider('missing'), undefined);
});

test('registerMockAiProviders registers both mock providers', () => {
  registerMockAiProviders();
  assert.ok(getAiProvider('mock-openai'));
  assert.ok(getAiProvider('mock-dify'));
});
