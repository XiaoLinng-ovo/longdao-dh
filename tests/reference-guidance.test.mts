import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeReferenceGuidance, referenceFailureCanDegrade } from '../apps/server/src/infrastructure/reference-guidance.ts';
import { validateReferenceEvidence } from '../apps/server/src/modules/fission-reference.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';

test('reported visual-only response accepts timeRange and no selling point, without inventing speech', () => {
  const response = { scene: '男士灰色上衣展示', shots: [
    { timeRange: '0.079-1.190秒', visual: '领口近景', voiceover: '未经核实的模型口播' },
    { timeRange: '2.301-3.411秒', visual: '正面全身' },
    { timeRange: '4.522-5.633秒', visual: '背面展示' },
    { timeRange: '6.743-7.854秒', visual: '侧面展示' },
  ] };
  const before = structuredClone(response);
  const checked = validateReferenceEvidence({ analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true,
    videoId: 'video', inputAssetId: 'asset', durationSeconds: 8.033333, frames: [{ assetId: 'frame' }],
    referenceCoverage: { mode: 'visual-only', omittedSegments: 0 } }, aiStructuredOutput: response });
  const shots = checked.output.shots as any[];
  assert.equal(shots.length, 4); assert.equal(shots[0].sourceStartSeconds, 0.079);
  assert.equal(shots[0].sourceEndSeconds, 1.19); assert.equal(shots[0].sellingPoint, '');
  assert.ok(shots.every(shot => shot.voiceover === '')); assert.deepEqual(response, before);
});

test('absent or malformed reference results and timing degrade without invented source ranges', () => {
  for (const value of [null, {}, { shots: [null, { visual: '服装展示', sourceStartSeconds: -1, sourceEndSeconds: 99 }] },
    { creativeMethod: {}, shots: [{ visual: '衣领', timeRange: '无法确认' }] }]) {
    const output = normalizeReferenceGuidance(value, 8);
    assert.ok(output.creativeMethod);
    for (const shot of output.shots as any[]) assert.equal(shot.sourceStartSeconds, undefined);
  }
  assert.equal((normalizeReferenceGuidance(null, NaN).referenceAnalysis as any).status, 'unavailable');
});

test('reference failure fallback excludes billing, permissions, cancellation and explicit upstream rejection', () => {
  for (const code of ['SHOT_MATCH_INVALID', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_NETWORK_ERROR', 'AI_PROVIDER_EMPTY_CONTENT', 'VIDEO_FRAME_EXTRACTION_FAILED', 'REFERENCE_QUALITY_BLOCKED', 'REFERENCE_QUALITY_INSUFFICIENT']) assert.equal(referenceFailureCanDegrade(code), true, code);
  for (const code of ['TASK_ENTERPRISE_ACCESS_REVOKED', 'INSUFFICIENT_CREDITS', 'AI_PROVIDER_HTTP_ERROR', 'CONTENT_REJECTED', 'TASK_CANCELLED', 'REFERENCE_REVIEW_EXECUTION_UNKNOWN', 'REFERENCE_REVIEW_SCOPE_CHANGED', 'REFERENCE_LOOKUP_EXECUTION_UNKNOWN', 'REFERENCE_MODEL_EXECUTION_UNKNOWN', null]) assert.equal(referenceFailureCanDegrade(code), false, String(code));
});

test('visual-only prompt shares typed timing example and explicitly permits absent speech and selling point', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', parameters: { renderMode: 'ai-original',
    visualFrames: [{ dataUrl: 'fixture' }], analysisEvidence: { analysisBasis: 'video-frames', durationSeconds: 1.2 } } });
  const example = JSON.parse(prompt.userPrompt.split('必须严格输出的 JSON 结构如下：')[1].split('只输出一个完整结果对象。')[0]);
  assert.equal(example.shots[0].sourceEndSeconds, 1.2);
  assert.match(prompt.systemPrompt, /sellingPoint 可以为空/);
  assert.match(prompt.systemPrompt, /voiceover 留空/);
});
test('historical uncertain text review remains recoverable, unlike unknown paid execution',()=>{
  assert.equal(referenceFailureCanDegrade('REFERENCE_REVIEW_UNCERTAIN'),true);
  assert.equal(referenceFailureCanDegrade('REFERENCE_REVIEW_UNAVAILABLE'),true);
  assert.equal(referenceFailureCanDegrade('REFERENCE_REVIEW_EXECUTION_UNKNOWN'),false);
});
