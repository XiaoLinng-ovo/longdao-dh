import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertNativeTranscript } from '../apps/server/src/infrastructure/original-execution.ts';
import { OriginalNativeMediaError } from '../apps/server/src/infrastructure/original-native-media.ts';

test('native mismatch preserves exact texts and classifies differences without fuzzy acceptance', () => {
  for (const [expected, actual, mismatchKind] of [
    ['先看整体。', '先看整体，越看越喜欢。', 'extra-content'],
    ['先看整体，再看细节。', '先看整体。', 'missing-content'],
    ['容量五百毫升。', '容量六百毫升。', 'changed-content'],
    ['穿得合心意。', '穿的核心意。', 'changed-content'],
  ]) {
    assert.throws(() => assertNativeTranscript(expected, actual), error => {
      assert.ok(error instanceof OriginalNativeMediaError);
      assert.equal(error.code, 'ORIGINAL_NATIVE_SCRIPT_MISMATCH');
      assert.equal(error.details.expectedText, expected);
      assert.equal(error.details.actualText, actual);
      assert.equal(error.details.mismatchKind, mismatchKind);
      assert.equal(error.details.reviewRequired, true);
      assert.match(String(error.details.expectedTextSha256), /^[a-f0-9]{64}$/);
      assert.match(String(error.details.actualTextSha256), /^[a-f0-9]{64}$/);
      return true;
    });
  }
  assert.doesNotThrow(() => assertNativeTranscript('容量５００ml。', '容量500ML！'));
});
