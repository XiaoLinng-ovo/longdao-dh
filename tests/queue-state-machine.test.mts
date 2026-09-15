import { test } from 'node:test';
import assert from 'node:assert/strict';

import { taskTransition, taskCommands, taskStatuses } from '../apps/server/src/modules/generation-state.ts';
import { campaignTransition, campaignCommands, campaignStatuses } from '../apps/server/src/modules/campaign-state.ts';

test('status enums match the expected exact ordering', () => {
  assert.deepEqual(taskStatuses, ['queued', 'running', 'succeeded', 'failed', 'cancelled']);
  assert.deepEqual(campaignStatuses, ['draft', 'pending_review', 'approved', 'active', 'paused', 'completed', 'failed', 'rejected']);
});

test('taskTransition returns the correct target for every legal command', () => {
  assert.equal(taskTransition('queued', 'start')?.to, 'running');
  assert.equal(taskTransition('running', 'complete')?.to, 'succeeded');
  assert.equal(taskTransition('running', 'fail')?.to, 'failed');
  assert.equal(taskTransition('queued', 'cancel')?.to, 'cancelled');
  assert.equal(taskTransition('failed', 'retry')?.to, 'queued');
});

test('taskTransition idempotently replays a transition already at its target state', () => {
  assert.equal(taskTransition('queued', 'cancel')?.to, 'cancelled');
  const replay = taskTransition('cancelled', 'cancel');
  assert.ok(replay);
  assert.equal(replay.to, 'cancelled');

  assert.equal(taskTransition('running', 'start')?.to, 'running');
  assert.equal(taskTransition('succeeded', 'complete')?.to, 'succeeded');
  assert.equal(taskTransition('queued', 'retry')?.to, 'queued');
});

test('taskTransition targets and requirement metadata', () => {
  assert.equal(taskTransition('failed', 'retry')?.to, 'queued');
  assert.equal(taskTransition('queued', 'cancel')?.to, 'cancelled');
  assert.equal(taskTransition('queued', 'start')?.to, 'running');
  assert.equal(taskTransition('running', 'complete')?.requires, 'outputAssetId');
  assert.equal(taskTransition('running', 'fail')?.requires, 'errorCode');
});

test('taskTransition returns null for invalid transitions', () => {
  assert.equal(taskTransition('succeeded', 'start'), null);
  assert.equal(taskTransition('failed', 'start'), null);
  assert.equal(taskTransition('cancelled', 'start'), null);
  assert.equal(taskTransition('queued', 'complete'), null);
  assert.equal(taskTransition('queued', 'fail'), null);
  assert.equal(taskTransition('failed', 'complete'), null);
  assert.equal(taskTransition('succeeded', 'fail'), null);
  assert.equal(taskTransition('running', 'retry'), null);
  assert.equal(taskTransition('cancelled', 'retry'), null);
});

test('campaignTransition follows the complete main lifecycle', () => {
  assert.equal(campaignTransition('draft', 'submit')?.to, 'pending_review');
  assert.equal(campaignTransition('pending_review', 'approve')?.to, 'approved');
  assert.equal(campaignTransition('approved', 'launch')?.to, 'active');
  assert.equal(campaignTransition('active', 'pause')?.to, 'paused');
  assert.equal(campaignTransition('paused', 'resume')?.to, 'active');
  assert.equal(campaignTransition('active', 'complete')?.to, 'completed');
});

test('campaignTransition supports resubmit from rejected and reason requirements', () => {
  assert.equal(campaignTransition('rejected', 'submit')?.to, 'pending_review');
  assert.equal(campaignTransition('pending_review', 'reject')?.reasonRequired, true);
  assert.equal(campaignTransition('pending_review', 'approve')?.reasonRequired, false);
});

test('campaignCommands.complete can be reached from both active and paused', () => {
  assert.ok(campaignCommands.complete.from.includes('active'));
  assert.ok(campaignCommands.complete.from.includes('paused'));
});
