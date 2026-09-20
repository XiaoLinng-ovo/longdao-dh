import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_TASK_TIMEOUT_SECONDS, DEFAULT_TASK_MAX_RETRIES, normalizeTimeout, normalizeMaxRetries } from '../apps/server/src/modules/generation-controls.ts';

test('生成任务控制：默认超时与重试上限符合设计（30 分钟 / 3 次）', () => {
  assert.equal(DEFAULT_TASK_TIMEOUT_SECONDS, 1800);
  assert.equal(DEFAULT_TASK_MAX_RETRIES, 3);
  assert.equal(normalizeTimeout(undefined), 1800);
  assert.equal(normalizeMaxRetries(undefined), 3);
});

test('生成任务控制：超时与重试入参会被夹紧到合法区间', () => {
  assert.equal(normalizeTimeout(0), 1);
  assert.equal(normalizeTimeout(-5), 1);
  assert.equal(normalizeTimeout(999_999), 86_400);
  assert.equal(normalizeTimeout(120), 120);
  assert.equal(normalizeMaxRetries(-1), 0);
  assert.equal(normalizeMaxRetries(999), 20);
  assert.equal(normalizeMaxRetries(5), 5);
});

test('生成任务控制：非有限数值回落到默认值，避免 NaN 写入数据库', () => {
  assert.equal(normalizeTimeout(Number.NaN), 1800);
  assert.equal(normalizeTimeout(Number.POSITIVE_INFINITY), 1800);
  assert.equal(normalizeMaxRetries(Number.NaN), 3);
  assert.equal(normalizeMaxRetries(Number.POSITIVE_INFINITY), 3);
});
