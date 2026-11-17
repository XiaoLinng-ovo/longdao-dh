import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRejectedVideoSubmission, isLegacyRejectedVideoSubmission } from '../apps/server/src/infrastructure/ai-providers/video-submission.ts';

test('only explicit submission rejections permit a new paid request', () => {
  for(const status of [400,401,403,404,405,413,415,422])assert.ok(isRejectedVideoSubmission('submit',status));
  for(const status of [408,409,429,500,502,503,504,undefined])assert.equal(isRejectedVideoSubmission('submit',status),false);
  assert.equal(isRejectedVideoSubmission('download',403),false);
  assert.equal(isRejectedVideoSubmission('poll',403),false);
  assert.ok(isLegacyRejectedVideoSubmission('VIDEO_PROVIDER_HTTP_ERROR','提交视频镜头接口返回 HTTP 403，请求时长为 5 秒'));
  assert.equal(isLegacyRejectedVideoSubmission('VIDEO_PROVIDER_HTTP_ERROR','下载已生成视频接口返回 HTTP 403；保留任务号'),false);
  assert.equal(isLegacyRejectedVideoSubmission('VIDEO_SUBMISSION_UNCERTAIN','提交视频镜头接口返回 HTTP 403'),false);
});

test('quote conflict is retryable only when the upstream explicitly confirms no dispatch', () => {
  const rejection = { code: 'video_pricing_changed', dispatch: 'rejected' };
  assert.equal(isRejectedVideoSubmission('submit', 409, rejection), true);
  assert.equal(isRejectedVideoSubmission('submit', 409, { code: 'video_pricing_changed' }), false);
  assert.equal(isRejectedVideoSubmission('submit', 409, { code: 'invalid_request_error', dispatch: 'rejected' }), false);
  assert.equal(isRejectedVideoSubmission('submit', 500, rejection), false);
  assert.equal(isRejectedVideoSubmission('poll', 409, rejection), false);
  assert.equal(isLegacyRejectedVideoSubmission('VIDEO_PROVIDER_HTTP_ERROR', '提交视频镜头接口返回 HTTP 409；报价失效'), false);
});
