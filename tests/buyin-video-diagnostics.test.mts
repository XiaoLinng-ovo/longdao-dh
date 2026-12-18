import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveVideoDiagnostic, collectorVideoDiagnostic, unconfirmedVideoDiagnostic } from '../apps/server/src/modules/buyin-video-diagnostics.ts';
import { RequestTimeoutError } from '../apps/server/src/infrastructure/request-deadline.ts';

const productId = '1';
const videoId = '7690847101840456063';

test('collector diagnostics keep distinct causes and allowlist numeric evidence', () => {
  const notReady = collectorVideoDiagnostic(productId, videoId, 'preview-metadata-unavailable', { readyState: 0, source: 'private-url' });
  const mediaError = collectorVideoDiagnostic(productId, videoId, 'preview-media-load-error', { mediaCode: 4, networkState: 'unsafe' });
  const notOnDisk = collectorVideoDiagnostic(productId, videoId, 'download-file-not-ready', { completed: 1, files: 0 });
  assert.notEqual(notReady.conclusion, mediaError.conclusion);
  assert.notEqual(notReady.stage, notOnDisk.stage);
  assert.deepEqual(notReady.evidence, { readyState: 0 });
  assert.deepEqual(mediaError.evidence, { mediaCode: 4 });
  assert.deepEqual(notOnDisk.evidence, { completed: 1, files: 0 });
  assert.equal(collectorVideoDiagnostic(productId, videoId, '__proto__', null).code, 'plugin-operation-unconfirmed');
  assert.equal(unconfirmedVideoDiagnostic(productId, videoId).code, 'no-verified-file-unconfirmed');
});

test('upload, reread, local file, and transaction failures remain distinguishable without raw error text', () => {
  const denied = archiveVideoDiagnostic(productId, videoId, 'storage-video-put', { name: 'AccessDenied', message: 'private-key' });
  const timeout = archiveVideoDiagnostic(productId, videoId, 'storage-video-read', new Error('private-url', { cause: new RequestTimeoutError(1000) }));
  const missing = archiveVideoDiagnostic(productId, videoId, 'archive-file', { code: 'ENOENT', message: 'private-path' });
  const transaction = archiveVideoDiagnostic(productId, videoId, 'bind', new Error('private-db'));
  assert.deepEqual([denied.code, timeout.code, missing.code, transaction.code], [
    'archive-storage-video-put-permission-denied', 'archive-storage-video-read-timeout', 'archive-file-missing', 'archive-bind-failed',
  ]);
  assert.doesNotMatch(JSON.stringify([denied, timeout, missing, transaction]), /private-/);
});
