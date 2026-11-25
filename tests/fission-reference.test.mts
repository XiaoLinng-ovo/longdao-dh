import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateReferenceAudio, validateReferenceEvidence } from '../apps/server/src/modules/fission-reference.ts';
import { presentGeneration } from '../apps/server/src/modules/fission-presentation.ts';

const fixture = () => ({ analysisEvidence: {
  analysisBasis: 'video-frames', audioAnalyzed: true, videoId: 'video', inputAssetId: 'asset', durationSeconds: 5,
  frames: [{ assetId: 'frame', timeSeconds: 1 }], noSpeech: true, noSpeechReason: 'no-audio-track',
}, aiStructuredOutput: { scene: 'Reference scene', creativeMethod: { hookPattern: 'Question', pacing: 'Fast', demonstration: 'Details', conversion: 'View', reusableTechniques: ['Close ups'], avoidCopying: ['Room'] },
  shots: [{ visual: 'Reference room', sellingPoint: 'Details', sourceStartSeconds: 0, sourceEndSeconds: 5 }] } });
test('strict reference audio validation remains separate from optional original guidance', () => {
  assert.ok(validateReferenceEvidence(fixture()));
  for (const patch of [{ analysisBasis: 'metadata-only' }, { audioAnalyzed: false }, { frames: [] }, { noSpeechReason: 'empty-asr' }]) {
    const value = fixture(); Object.assign(value.analysisEvidence, patch); assert.throws(() => validateReferenceAudio(value.analysisEvidence));
    assert.doesNotThrow(() => validateReferenceEvidence(value));
  }
  const invalid = fixture(); invalid.aiStructuredOutput.shots[0].sourceEndSeconds = 7;
  assert.equal((validateReferenceEvidence(invalid).output.shots as any[])[0].sourceEndSeconds, undefined);
});
test('spoken reference requires a completed proofread without unresolved doubts', () => {
  const value: any = fixture(); delete value.analysisEvidence.noSpeech; delete value.analysisEvidence.noSpeechReason;
  const transcript = { model: 'fixture', text: '这是原视频的介绍', segments: [{ start: 0, end: 2, text: '这是原视频的介绍' }] };
  Object.assign(value.analysisEvidence, { transcript, asrTranscript: transcript, transcriptProofread: { status: 'completed', issues: [] } });
  assert.ok(validateReferenceEvidence(value));
  value.analysisEvidence.transcriptProofread.issues.push({ reason: 'Unknown brand' });
  assert.throws(() => validateReferenceAudio(value.analysisEvidence), /疑点/);
  assert.doesNotThrow(() => validateReferenceEvidence(value));
  value.analysisEvidence.transcriptProofread = { status: 'partial', issues: [] };
  assert.throws(() => validateReferenceAudio(value.analysisEvidence), /文字核查未完成/);
  value.analysisEvidence.transcriptProofread.warning = '请求超时（60 秒）';
  assert.throws(() => validateReferenceAudio(value.analysisEvidence), /文字核查未完成.*60 秒.*保留语音草稿/);
});
test('audio gate runs before a vision result exists and reports the number of unresolved issues', () => {
  const value: any = fixture().analysisEvidence;
  delete value.noSpeech; delete value.noSpeechReason;
  const transcript = { text: '清晰口播', segments: [{ start: 0, end: 2, text: '清晰口播' }] };
  Object.assign(value, { transcript, asrTranscript: transcript, transcriptProofread: { status: 'completed', issues: [] } });
  assert.ok(validateReferenceAudio(value));
  value.transcriptProofread.issues.push({ index: 0, message: '原音不清晰' });
  assert.throws(() => validateReferenceAudio(value), /1 处未核实疑点.*已停止后续模型调用/);
});
test('operators cannot read reference diagnostics but administrators and legacy flows retain them', () => {
  const row = { type: 'frame-analysis', parameters: { workflowVersion: 2, transcribeAudio: true, ...fixture() }, providerResult: { rawResponse: 'private original' } };
  assert.equal(presentGeneration(row, 'brand_operator').parameters.analysisEvidence, undefined);
  assert.equal(presentGeneration(row, 'brand_operator').providerResult, null);
  assert.equal(presentGeneration(row, 'platform_admin'), row);
  const legacy = { ...row, parameters: { ...row.parameters, workflowVersion: 1 } };
  assert.equal(presentGeneration(legacy, 'brand_operator'), legacy);
});
