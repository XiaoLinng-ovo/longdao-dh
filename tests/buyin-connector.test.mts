import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buyinSelectedAllianceAdapter as adapter } from '../apps/server/src/infrastructure/buyin-selected-alliance/adapter.ts';

test('Baiying connector fails closed and never trusts arbitrary authorization redirects', async t => {
  const previous = { ...process.env };
  let calls = 0;
  let response: unknown = {};
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    assert.equal(options?.redirect, 'error');
    assert.equal((options?.headers as Record<string, string>).Authorization, 'Bearer private-connector-key');
    return new Response(JSON.stringify(response));
  });
  try {
    delete process.env.BUYIN_OFFICIAL_AUTH_ENABLED;
    await assert.rejects(adapter.buildAuthorizationUrl({ state: 'state', redirectUri: 'https://app.example/callback' }), /DISABLED/);
    assert.equal(calls, 0);
    process.env.BUYIN_OFFICIAL_AUTH_ENABLED = 'true';
    delete process.env.BUYIN_CONNECTOR_BASE_URL;
    await assert.rejects(adapter.buildAuthorizationUrl({ state: 'state', redirectUri: 'https://app.example/callback' }), /NOT_CONFIGURED/);
    assert.equal(calls, 0);
    process.env.NODE_ENV = 'production';
    process.env.BUYIN_CONNECTOR_BASE_URL = 'https://cloud-connector.example';
    process.env.BUYIN_CONNECTOR_API_KEY = 'private-connector-key';
    process.env.BUYIN_AUTHORIZATION_ALLOWED_HOSTS = 'official.example';
    for (const authorizationUrl of ['https://attacker.example/?state=state', 'http://official.example/?state=state',
      'https://official.example/?state=other', 'https://user:secret@official.example/?state=state']) {
      response = { authorizationUrl };
      await assert.rejects(adapter.buildAuthorizationUrl({ state: 'state', redirectUri: 'https://app.example/callback' }), /URL_INVALID/);
    }
    response = { authorizationUrl: 'https://official.example/?state=state' };
    assert.equal(await adapter.buildAuthorizationUrl({ state: 'state', redirectUri: 'https://app.example/callback' }), response.authorizationUrl);
    response = { productSearch: true, productDetail: false, sku: true, popularVideos: true };
    assert.deepEqual(await adapter.verifyCapabilities({ credentialRef: 'cloud-only' }), {
      productSearch: true, productDetail: false, sku: true, popularVideos: false,
    });
    response = { error: { message: 'access_token=secret' }, productSearch: true };
    await assert.rejects(adapter.verifyCapabilities({ credentialRef: 'cloud-only' }), /RESPONSE_INVALID/);
    process.env.BUYIN_CONNECTOR_BASE_URL = 'http://cloud-connector.example';
    await assert.rejects(adapter.verifyCapabilities({ credentialRef: 'cloud-only' }), /URL_INVALID/);
  } finally { process.env = previous; }
});
