import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeFrameAnalysisOutput, FrameAnalysisOutputError } from '../apps/server/src/workers/frame-analysis-output.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';

const method = { hookPattern: 'Question', pacing: 'Observed frames only', demonstration: 'Close-up', conversion: 'Details', reusableTechniques: ['Product details'], avoidCopying: ['Original scene'] };
const shot = { sourceStartSeconds: 0, sourceEndSeconds: 3, sellingPoint: 'Visible appearance', visual: 'Cup on desk' };
const output = { scene: 'Desk', creativeMethod: method, shots: [shot] };
const input = { original: true, transcribeAudio: true, durationSeconds: 46.042993 };

test('shot fields normalize numeric strings without inventing missing source ranges', () => {
  const normalized = normalizeFrameAnalysisOutput({ ...output, shots: [{ ...shot, sourceStartSeconds: ' 0.34 ', sourceEndSeconds: '20.42' }] }, input);
  assert.deepEqual(normalized.shots, [{ ...shot, sourceStartSeconds: 0.34, sourceEndSeconds: 20.42 }]);
  assert.throws(() => normalizeFrameAnalysisOutput({ ...output, shots: [{ visual: 'Cup', timeRange: '0-3s' }] }, input), /第 1 个镜头.*sourceStartSeconds/);
});

test('invalid matches report the exact shot and field, preserving strict source evidence', () => {
  for (const value of [true, null, '', '3秒', 'Infinity', Infinity, NaN]) {
    assert.throws(() => normalizeFrameAnalysisOutput({ ...output, shots: [shot, { ...shot, sourceEndSeconds: value }] }, input), error =>
      error instanceof FrameAnalysisOutputError && error.code === 'SHOT_MATCH_INVALID' && error.message.includes('第 2 个镜头'));
  }
  for (const changes of [{ sourceStartSeconds: -1 }, { sourceEndSeconds: 50 }, { sourceEndSeconds: 0 }, { sellingPoint: '' }, { visual: ' ' }]) {
    assert.throws(() => normalizeFrameAnalysisOutput({ ...output, shots: [{ ...shot, ...changes }] }, input), /口播转写已保存.*可重试镜头匹配/);
  }
  assert.throws(() => normalizeFrameAnalysisOutput({ ...output, shots: [] }, input), /shots.*1 至 50/);
  assert.throws(() => normalizeFrameAnalysisOutput(output, { ...input, durationSeconds: NaN }), /原视频时长/);
  assert.throws(() => normalizeFrameAnalysisOutput({ ...output, creativeMethod: {} }, input), error => error instanceof FrameAnalysisOutputError && error.code === 'CREATIVE_METHOD_INVALID');
  assert.throws(() => normalizeFrameAnalysisOutput(null, input), error => error instanceof FrameAnalysisOutputError && error.code === 'AI_ANALYSIS_OUTPUT_INVALID');
});

test('visual-only analysis is not forced to invent audio matches', () => {
  assert.deepEqual(normalizeFrameAnalysisOutput({ hook: 'Look at the cup', shots: [] }, { original: false, transcribeAudio: false, durationSeconds: NaN }), { hook: 'Look at the cup', shots: [] });
});

test('audio analysis JSON example matches all backend-required fields and bounded source duration', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', parameters: {
    renderMode: 'ai-original', transcribeAudio: true, visualFrames: [{ dataUrl: 'fixture' }],
    analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, durationSeconds: 1.2, transcript: { segments: [{ start: 0, end: 1.2, text: 'Cup' }] } },
  } });
  const example = JSON.parse(prompt.userPrompt.split('必须严格输出的 JSON 结构如下：')[1].split('额外结构要求：')[0]);
  assert.equal(example.shots[0].sourceEndSeconds, 1.2);
  assert.doesNotThrow(() => normalizeFrameAnalysisOutput(example, { ...input, durationSeconds: 1.2 }));
});
