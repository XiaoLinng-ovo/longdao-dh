import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskTransition } from '../apps/server/src/modules/generation-state.ts';

test('task lifecycle follows the worker transition graph', () => {
  assert.equal(taskTransition('queued', 'start')?.to, 'running');
  assert.equal(taskTransition('running', 'complete')?.to, 'succeeded');
  assert.equal(taskTransition('running', 'fail')?.to, 'failed');
  assert.equal(taskTransition('failed', 'retry')?.to, 'queued');
  assert.equal(taskTransition('queued', 'cancel')?.to, 'cancelled');
});

test('invalid task transitions are rejected', () => {
  assert.equal(taskTransition('queued', 'complete'), null);
  assert.equal(taskTransition('queued', 'fail'), null);
  assert.equal(taskTransition('succeeded', 'retry'), null);
  assert.equal(taskTransition('cancelled', 'start'), null);
  assert.equal(taskTransition('failed', 'cancel'), null);
});

test('complete requires an output asset', () => {
  assert.equal(taskTransition('running', 'complete')?.requires, 'outputAssetId');
});

test('fail requires an error code', () => {
  assert.equal(taskTransition('running', 'fail')?.requires, 'errorCode');
});
