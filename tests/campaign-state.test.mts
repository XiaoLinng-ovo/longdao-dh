import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campaignTransition } from '../apps/server/src/modules/campaign-state.ts';

test('campaign lifecycle follows the approved transition graph', () => {
  assert.equal(campaignTransition('draft', 'submit')?.to, 'pending_review');
  assert.equal(campaignTransition('pending_review', 'approve')?.to, 'approved');
  assert.equal(campaignTransition('approved', 'launch')?.to, 'active');
  assert.equal(campaignTransition('active', 'pause')?.to, 'paused');
  assert.equal(campaignTransition('paused', 'resume')?.to, 'active');
  assert.equal(campaignTransition('active', 'complete')?.to, 'completed');
});

test('rejected campaigns can be resubmitted', () => {
  assert.equal(campaignTransition('rejected', 'submit')?.to, 'pending_review');
});

test('invalid transitions are rejected', () => {
  assert.equal(campaignTransition('draft', 'launch'), null);
  assert.equal(campaignTransition('pending_review', 'pause'), null);
  assert.equal(campaignTransition('approved', 'resume'), null);
  assert.equal(campaignTransition('completed', 'pause'), null);
  assert.equal(campaignTransition('active', 'approve'), null);
});

test('reject requires a reason', () => {
  assert.equal(campaignTransition('pending_review', 'reject')?.reasonRequired, true);
  assert.equal(campaignTransition('pending_review', 'approve')?.reasonRequired, false);
});
