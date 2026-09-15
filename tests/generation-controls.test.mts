import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clampProgress, normalizeTimeout, normalizeMaxRetries, DEFAULT_TASK_TIMEOUT_SECONDS, DEFAULT_TASK_MAX_RETRIES } from '../apps/server/src/modules/generation-controls.ts';

test('clampProgress keeps values within 0 and 100', () => {
  assert.equal(clampProgress(0), 0);
  assert.equal(clampProgress(100), 100);
  assert.equal(clampProgress(57.6), 58);
  assert.equal(clampProgress(-5), 0);
  assert.equal(clampProgress(120), 100);
  assert.equal(clampProgress(Number.NaN), 0);
});

test('normalizeTimeout applies defaults and bounds', () => {
  assert.equal(normalizeTimeout(undefined), DEFAULT_TASK_TIMEOUT_SECONDS);
  assert.equal(normalizeTimeout(0), 1);
  assert.equal(normalizeTimeout(99999), 86400);
  assert.equal(normalizeTimeout(900), 900);
});

test('normalizeMaxRetries applies defaults and bounds', () => {
  assert.equal(normalizeMaxRetries(undefined), DEFAULT_TASK_MAX_RETRIES);
  assert.equal(normalizeMaxRetries(-1), 0);
  assert.equal(normalizeMaxRetries(99), 20);
  assert.equal(normalizeMaxRetries(5), 5);
});
