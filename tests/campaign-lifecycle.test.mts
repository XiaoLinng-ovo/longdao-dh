import { test } from 'node:test';
import assert from 'node:assert/strict';

import { campaignTransition, campaignCommands } from '../apps/server/src/modules/campaign-state.ts';

test('campaign withdraw moves pending_review back to draft', () => {
  assert.equal(campaignTransition('pending_review', 'withdraw')?.to, 'draft');
  assert.equal(campaignTransition('pending_review', 'withdraw')?.event, 'withdrawn');
  assert.equal(campaignTransition('pending_review', 'withdraw')?.reasonRequired, false);
});

test('campaign fail moves active to failed and requires a reason', () => {
  const spec = campaignTransition('active', 'fail');
  assert.ok(spec);
  assert.equal(spec.to, 'failed');
  assert.equal(spec.reasonRequired, true);
});

test('campaign reject is also allowed from approved as a restricted path', () => {
  const spec = campaignTransition('approved', 'reject');
  assert.ok(spec);
  assert.equal(spec.to, 'rejected');
  assert.equal(spec.reasonRequired, true);
});

test('campaign withdraw idempotently replays when already at draft', () => {
  assert.equal(campaignTransition('draft', 'withdraw')?.to, 'draft');
});

test('campaign withdraw/fail are rejected for invalid source states', () => {
  assert.equal(campaignTransition('active', 'withdraw'), null);
  assert.equal(campaignTransition('draft', 'fail'), null);
  assert.equal(campaignTransition('completed', 'fail'), null);
  assert.equal(campaignTransition('rejected', 'fail'), null);
});

test('campaign completed stays a terminal state', () => {
  assert.equal(campaignTransition('completed', 'withdraw'), null);
  assert.equal(campaignTransition('completed', 'fail'), null);
  assert.equal(campaignTransition('completed', 'pause'), null);
});

test('campaignCommands declares the full lifecycle command surface', () => {
  assert.deepEqual(Object.keys(campaignCommands).sort(), ['approve', 'complete', 'fail', 'launch', 'pause', 'reject', 'resume', 'submit', 'withdraw'].sort());
});
