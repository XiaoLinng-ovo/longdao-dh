import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertRecreationSnapshot, recreationPolicy, recreationSnapshot, sameRecreationPolicy } from '../apps/server/src/infrastructure/recreation-policy.ts';

test('adaptation and confirmed voice bind snapshots but retry cache identities do not', () => {
  const parameters = { count: 2, recreationPolicy: { version: 1, variants: ['scene', 'opening'] },
    adaptationPolicyVersion: 1, speechFingerprint: 'voice-1' };
  const saved = { ...parameters, generationSnapshot: JSON.parse(JSON.stringify(recreationSnapshot(parameters))) };
  assert.doesNotThrow(() => assertRecreationSnapshot({ ...saved, speechCacheTaskId: 'original-task' }));
  for (const change of [{ adaptationPolicyVersion: 2 }, { adaptationPolicyVersion: undefined },
    { speechFingerprint: 'voice-2' }, { speechFingerprint: undefined }]) {
    assert.throws(() => assertRecreationSnapshot({ ...saved, ...change }), /快照不一致/);
  }
  assert.equal('adaptationPolicyVersion' in recreationSnapshot({ count: 1 }), false);
  assert.equal('speechFingerprint' in recreationSnapshot({ count: 1 }), false);
});

test('recreation policy is a strict fixed-size whitelist and defaults legacy data to structure', () => {
  const policy = { version: 1, variants: ['structure', 'scene'] };
  const validated = recreationPolicy(policy, 2);
  assert.deepEqual(validated, policy);
  assert.notEqual(validated.variants, policy.variants);
  assert.equal(sameRecreationPolicy(undefined, { version: 1, variants: ['structure'] }, 1), true);
  for (const invalid of [null, [], { ...policy, version: 2 }, { ...policy, prompt: 'custom' }, { ...policy, variants: ['scene'] }, { ...policy, variants: ['scene', 'custom'] }]) {
    assert.throws(() => recreationPolicy(invalid, 2), /版本策略/);
  }
});

test('snapshot validation handles JSONB order and optional fields, rejects changed inputs and retains legacy behavior', () => {
  const parameters = { count: 1, recreationVariantCount: 2, recreationPolicy: { version: 1, variants: ['scene', 'opening'] },
    sourceAssetId: 'source', productBriefRevision: 'revision', durationSeconds: 5, analysisTaskId: 'analysis',
    storyboardTaskId: 'script', storyboardVariantIndex: 0, storyboardConfirmation: 'token', rawTranscript: 'SECRET' };
  const snapshot = recreationSnapshot(parameters);
  assert.equal(snapshot.variantCount, 2);
  assert.ok(!JSON.stringify(snapshot).includes('SECRET'));
  const reordered = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(snapshot))).reverse());
  reordered.policy = { variants: reordered.policy.variants, version: 1 };
  const saved = { ...parameters, generationSnapshot: reordered };
  assert.equal(assertRecreationSnapshot(saved), JSON.stringify(snapshot));
  for (const change of [{ durationSeconds: 10 }, { storyboardVariantIndex: 1 }, { storyboardConfirmation: 'other' }, { analysisTaskId: 'other' },
    { recreationPolicy: { version: 1, variants: ['scene', 'scene'] } }, { generationSnapshot: undefined }]) {
    assert.throws(() => assertRecreationSnapshot({ ...saved, ...change }), /快照不一致/);
  }
  assert.equal(assertRecreationSnapshot({ count: 1 }), undefined);
});

test('transition mode is immutable when present and absent on legacy snapshots', () => {
  const parameters = { count: 1, recreationPolicy: { version: 1, variants: ['scene'] } };
  assert.equal('transitionMode' in recreationSnapshot(parameters), false);
  const legacy = { ...parameters, generationSnapshot: JSON.parse(JSON.stringify(recreationSnapshot(parameters))) };
  assert.doesNotThrow(() => assertRecreationSnapshot(legacy));
  for (const transitionMode of ['cut', 'tail-reference']) {
    const current = { ...parameters, transitionMode };
    const saved = { ...current, generationSnapshot: JSON.parse(JSON.stringify(recreationSnapshot(current))) };
    assert.doesNotThrow(() => assertRecreationSnapshot(saved));
    assert.throws(() => assertRecreationSnapshot({ ...saved, transitionMode: transitionMode === 'cut' ? 'tail-reference' : 'cut' }), /快照不一致/);
    assert.throws(() => assertRecreationSnapshot({ ...saved, transitionMode: undefined }), /快照不一致/);
  }
});
