import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isPromptKind, isPromptStatus, PROMPT_KINDS, PROMPT_STATUSES, registerPromptRoutes } from '../apps/server/src/modules/prompts.ts';
import { asNumber, summarizeAiCost, registerAiCostRoutes, type AiCostItem } from '../apps/server/src/modules/ai-cost.ts';

test('PROMPT_KINDS covers every generation prompt kind required by the design', () => {
  assert.deepEqual([...PROMPT_KINDS], ['frame-analysis', 'storyboard', 'product-video', 'batch-fission', 'review']);
});

test('PROMPT_STATUSES only exposes active and archived', () => {
  assert.deepEqual([...PROMPT_STATUSES], ['active', 'archived']);
});

test('isPromptKind accepts only declared prompt kinds', () => {
  assert.equal(isPromptKind('storyboard'), true);
  assert.equal(isPromptKind('product-video'), true);
  assert.equal(isPromptKind('unknown'), false);
  assert.equal(isPromptKind(''), false);
});

test('isPromptStatus accepts only declared prompt statuses', () => {
  assert.equal(isPromptStatus('active'), true);
  assert.equal(isPromptStatus('archived'), true);
  assert.equal(isPromptStatus('draft'), false);
});

test('registerPromptRoutes is a route registrar', () => {
  assert.equal(typeof registerPromptRoutes, 'function');
});

test('asNumber coerces database aggregate strings into finite numbers', () => {
  assert.equal(asNumber('42'), 42);
  assert.equal(asNumber('12.34'), 12.34);
  assert.equal(asNumber(null), 0);
  assert.equal(asNumber(undefined), 0);
  assert.equal(asNumber('not-a-number'), 0);
});

test('summarizeAiCost reduces item rows into the cost summary', () => {
  const items: AiCostItem[] = [
    { provider: 'openai', model: 'gpt-4o', promptVersion: 'v2', tasks: 10, succeeded: 9, failed: 1, costAmount: 3.5, costCurrency: 'CNY' },
    { provider: 'doubao', model: 'seed-1.6', promptVersion: 'v1', tasks: 5, succeeded: 5, failed: 0, costAmount: 1.25, costCurrency: 'CNY' },
  ];
  assert.deepEqual(summarizeAiCost(items), {
    totalTasks: 15,
    totalSucceeded: 14,
    totalFailed: 1,
    totalCostAmount: 4.75,
    currency: 'CNY',
  });
});

test('registerAiCostRoutes is a route registrar', () => {
  assert.equal(typeof registerAiCostRoutes, 'function');
});
