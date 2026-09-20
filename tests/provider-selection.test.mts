import { test } from 'node:test';
import assert from 'node:assert/strict';

import { selectGenerationProvider } from '../apps/server/src/workers/provider-selection.ts';

test('Provider 选择：已配置真实模型时优先使用工作区配置', () => {
  const selection = selectGenerationProvider({
    configured: { name: 'openai-compatible', model: 'deepseek-chat' },
    explicitProvider: 'mock-openai',
    explicitModel: 'gpt-4o-mini-mock',
  });
  assert.deepEqual(selection, { provider: 'openai-compatible', model: 'deepseek-chat', configured: true });
});

test('Provider 选择：未配置真实模型时明确标记未配置，禁止 mock 回退', () => {
  const selection = selectGenerationProvider({
    configured: null,
    explicitProvider: 'mock-dify',
    explicitModel: 'workflow-v1-mock',
  });
  assert.equal(selection.configured, false);
  assert.equal(selection.provider, 'openai-compatible');
  assert.equal(selection.model, 'unconfigured');
});

test('Provider 选择：显式非 mock provider 可作为真实 provider 使用', () => {
  const selection = selectGenerationProvider({
    configured: null,
    explicitProvider: 'custom-real-provider',
    explicitModel: 'model-x',
  });
  assert.deepEqual(selection, { provider: 'custom-real-provider', model: 'model-x', configured: true });
});
