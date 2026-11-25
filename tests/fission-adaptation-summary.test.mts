import assert from 'node:assert/strict';
import { test } from 'node:test';
import { presentAdaptationSummary } from '../apps/server/src/modules/fission-adaptation-summary.ts';

const secret = 'SECRET_TRANSCRIPT_PROMPT_BRAND_CLAIM';
const reference = (mode: string, omittedSegments = 0) => ({
  evidence: { referenceCoverage: { mode, omittedSegments, description: secret }, transcript: secret, frames: [{ description: secret }], prompt: secret },
  method: { hookPattern: secret, pacing: secret, demonstration: secret, conversion: secret, reusableTechniques: [secret], extra: secret },
});
test('adaptation summary only returns fixed copy, enums and safe counts, never free model text', () => {
  const input = { reference: reference('partial-audio', 3), hasScript: true, current: false };
  const before = structuredClone(input);
  const result = presentAdaptationSummary(input);
  assert.deepEqual(input, before);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.deepEqual(Object.keys(result).sort(), ['coverage', 'methods', 'replacements', 'status', 'version']);
  assert.equal(result.coverage.mode, 'partial-audio');
  assert.equal(result.coverage.omittedSegments, 3);
  assert.equal(result.status, 'needs-review');
  assert.deepEqual(result.methods.map(m => m.key), ['hookPattern', 'pacing', 'demonstration', 'conversion']);
  assert.ok(result.methods.every(m => m.available));
});
for (const [mode, omitted, text] of [
  ['audio-visual', 0, '抽样画面'], ['partial-audio', 2, '存疑口播已排除'], ['visual-only', 4, '仅参考抽样画面'], ['visual-only', 0, '仅参考抽样画面'],
] as const) test('coverage is honestly mapped: ' + mode, () => {
  const summary = presentAdaptationSummary({ reference: reference(mode, omitted), hasScript: true, current: true });
  assert.equal(summary.coverage.mode, mode);
  assert.ok(summary.coverage.description.includes(text));
  assert.equal(summary.status, 'current');
});
test('no audio requires a verified missing audio track, unknown coverage stays unknown', () => {
  const input = reference('no-audio');
  assert.equal(presentAdaptationSummary({ reference: input, hasScript: false, current: false }).coverage.mode, 'unknown');
  Object.assign(input.evidence, { noSpeech: true, noSpeechReason: 'no-audio-track' });
  const summary = presentAdaptationSummary({ reference: input, hasScript: false, current: false });
  assert.equal(summary.coverage.mode, 'no-audio');
  assert.equal(summary.coverage.omittedSegments, undefined);
  assert.equal(summary.status, 'pending');
  const pending = presentAdaptationSummary({ reference: null, hasScript: false, current: false });
  assert.equal(pending.coverage.mode, 'unknown');
  assert.ok(pending.methods.every(m => !m.available));
});
test('malformed and contradictory coverage fields never echo untrusted values', () => {
  for (const [mode, count] of [[secret, 0], ['audio-visual', 2], ['partial-audio', 0], ['visual-only', -1], ['partial-audio', 1.5], ['partial-audio', Number.MAX_SAFE_INTEGER + 1]]) {
    const input = reference(String(mode), Number(count));
    const summary = presentAdaptationSummary({ reference: input, hasScript: false, current: false });
    assert.equal(summary.coverage.mode, 'unknown');
    assert.equal(summary.coverage.omittedSegments, undefined);
    assert.equal(JSON.stringify(summary).includes(secret), false);
  }
});
test('method completeness does not imply extraction of missing or non-text fields', () => {
  const input = reference('audio-visual');
  Object.assign(input.method, { hookPattern: '', pacing: null, demonstration: { prompt: secret }, conversion: '  ' });
  assert.ok(presentAdaptationSummary({ reference: input, hasScript: false, current: false }).methods.every(m => !m.available));
});
