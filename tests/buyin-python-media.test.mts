import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuyinMediaEnvironmentError, downloadBuyinPythonMedia, verifyBuyinPythonMedia } from '../apps/server/src/infrastructure/buyin-python-media.js';

test('deployed Python downloader preflight, URL rejection and missing runtime are explicit', async () => {
  await verifyBuyinPythonMedia();
  await assert.rejects(downloadBuyinPythonMedia('https://127.0.0.1/private?secret=do-not-log', 'https://www.douyin.com/video/123', 'test'), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /MEDIA_HOST_REJECTED/);
    assert.doesNotMatch(error.message, /do-not-log|127\.0\.0\.1/);
    return true;
  });
  const original = process.env.BUYIN_COLLECTOR_PYTHON;
  try {
    process.env.BUYIN_COLLECTOR_PYTHON = 'nonexistent-buyin-python-runtime';
    await assert.rejects(verifyBuyinPythonMedia(), BuyinMediaEnvironmentError);
  } finally {
    if (original === undefined) delete process.env.BUYIN_COLLECTOR_PYTHON;
    else process.env.BUYIN_COLLECTOR_PYTHON = original;
  }
});
