import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planOriginalTiming } from '../apps/server/src/infrastructure/original-timing.ts';

test('all integer targets retain exact video and audio frame boundaries', () => {
  for (let total = 4; total <= 180; total++) {
    let frame = 0;
    for (let remaining = total; remaining > 0;) {
      const duration = Math.min(12, remaining);
      const timing = planOriginalTiming({ startFrame: frame, requestedDurationSeconds: duration, speechDurationSeconds: 0.5 });
      assert.equal(timing.outputStartSeconds, frame / 24);
      assert.equal(timing.frameTiming.quantizationSeconds, 0);
      assert.equal(timing.speechTiming.outputEndSeconds, frame / 24 + 0.5);
      frame = timing.frameTiming.endFrame;
      remaining -= duration;
    }
    assert.equal(frame, total * 24);
  }
});

test('legacy fractional TTS durations round up and accumulate integer frames, not nominal seconds', () => {
  let frame = 0;
  for (let index = 0; index < 45; index++) {
    const timing = planOriginalTiming({ startFrame: frame, requestedDurationSeconds: 0.52, speechDurationSeconds: 0.52 });
    assert.equal(timing.frameTiming.endFrame - frame, 13);
    assert.equal(timing.outputStartSeconds, index * 13 / 24);
    assert.equal(timing.outputEndSeconds, (index + 1) * 13 / 24);
    assert.equal(timing.speechTiming.tempo, 1);
    assert.ok(timing.frameTiming.quantizationSeconds > 0 && timing.frameTiming.quantizationSeconds < 1 / 24);
    frame = timing.frameTiming.endFrame;
  }
  assert.equal(frame, 585);
});

test('captions estimate only the TTS window and exclude padded silence', () => {
  const timing = planOriginalTiming({ startFrame: 96, requestedDurationSeconds: 4, speechDurationSeconds: 0.5 });
  assert.deepEqual(timing.speechTiming, { method: 'tts-duration-estimated', sourceDurationSeconds: 0.5,
    tempo: 1, outputStartSeconds: 4, outputEndSeconds: 4.5, trailingPaddingSeconds: 3.5 });
  assert.equal(timing.outputEndSeconds, 8);
});

test('caption estimate follows the same tempo as accelerated speech', () => {
  const timing = planOriginalTiming({ startFrame: 192, requestedDurationSeconds: 4, speechDurationSeconds: 6 });
  assert.equal(timing.speechTiming.tempo, 1.5);
  assert.equal(timing.speechTiming.outputEndSeconds, 12);
  assert.equal(timing.speechTiming.trailingPaddingSeconds, 0);
  assert.throws(() => planOriginalTiming({ startFrame: 0, requestedDurationSeconds: 4, speechDurationSeconds: 8.01 }), /配音/);
});

test('minimum legacy duration preserves the 0.3 second TTS estimate', () => {
  const timing = planOriginalTiming({ startFrame: 0, requestedDurationSeconds: 0.5, speechDurationSeconds: 0.3 });
  assert.equal(timing.frameTiming.endFrame, 12);
  assert.equal(timing.speechTiming.outputEndSeconds, 0.3);
  assert.equal(timing.speechTiming.trailingPaddingSeconds, 0.2);
});

test('rejects invalid timing inputs and overflow including fractional frame rounding', () => {
  const valid = { startFrame: 0, requestedDurationSeconds: 4, speechDurationSeconds: 0.5 };
  for (const startFrame of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => planOriginalTiming({ ...valid, startFrame }));
  }
  for (const requestedDurationSeconds of [0, 0.49, 30.01, NaN, Infinity]) {
    assert.throws(() => planOriginalTiming({ ...valid, requestedDurationSeconds }));
  }
  for (const speechDurationSeconds of [0, 0.29, 31.01, NaN, Infinity]) {
    assert.throws(() => planOriginalTiming({ ...valid, speechDurationSeconds }));
  }
  assert.equal(planOriginalTiming({ ...valid, startFrame: 176 * 24 }).outputEndSeconds, 180);
  assert.throws(() => planOriginalTiming({ ...valid, startFrame: 176 * 24 + 1 }), /180/);
  assert.throws(() => planOriginalTiming({ ...valid, startFrame: 4308, requestedDurationSeconds: 0.52 }), /180/);
});
