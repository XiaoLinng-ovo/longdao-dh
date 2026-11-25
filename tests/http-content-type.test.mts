import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';

test('unsupported request bodies return a readable 415 envelope, not INTERNAL_ERROR', async () => {
  const app = buildApp();
  try {
    for (const headers of [
      { 'content-type': 'application/unsupported', 'x-request-id': 'unsupported-body' },
      { 'transfer-encoding': 'chunked', 'x-request-id': 'empty-proxied-body' },
    ]) {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/recreation-sessions', headers,
        ...(headers['content-type'] ? { payload: '{}' } : {}),
      });
      assert.equal(response.statusCode, 415);
      const body = response.json();
      assert.equal(body.data, null);
      assert.equal(body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
      assert.match(body.error.message, /请求内容格式不受支持/);
      assert.equal(body.requestId, headers['x-request-id']);
    }
  } finally { await app.close(); }
});
