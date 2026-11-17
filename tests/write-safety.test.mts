import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../apps/server/src/app.ts';

const allowedOrigin = (process.env.WEB_ORIGIN ?? 'http://127.0.0.1:4174').split(',')[0].trim();

test('rejects cross-origin writes without matching Origin', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/generation-tasks',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      payload: {},
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, 'ORIGIN_DENIED');
  } finally {
    await app.close();
  }
});

test('rejects writes with a mismatched Referer fallback', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/generation-tasks',
      headers: { referer: 'http://evil.example/campaign', 'content-type': 'application/json' },
      payload: {},
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, 'REFERER_DENIED');
  } finally {
    await app.close();
  }
});

test('requires CSRF token for cookie-authenticated writes without Origin or Referer', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: 'ld_session=session-token' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, 'CSRF_TOKEN_INVALID');
  } finally {
    await app.close();
  }
});

test('accepts matching CSRF token for cookie-authenticated writes without Origin or Referer', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: 'ld_session=session-token; ld_csrf=token-123', 'x-csrf-token': 'token-123' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.loggedOut, true);
    const setCookie = String(res.headers['set-cookie']);
    assert.match(setCookie, /ld_session=;/);
    assert.match(setCookie, /ld_csrf=;/);
  } finally {
    await app.close();
  }
});

test('same-origin writes pass Origin validation and fall through to session auth', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/generation-tasks',
      headers: { origin: allowedOrigin, 'content-type': 'application/json' },
      payload: { type: 'storyboard', idempotencyKey: 'write-safety-key-123' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'UNAUTHENTICATED');
  } finally {
    await app.close();
  }
});

test('issues a readable CSRF token through /api/auth/csrf', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({ method: 'GET', url: '/api/auth/csrf' });
    assert.equal(res.statusCode, 200);
    const token = res.json().data.csrfToken as string;
    assert.ok(token && token.length >= 32);
    assert.match(String(res.headers['set-cookie']), /ld_csrf=/);
  } finally {
    await app.close();
  }
});

test('openapi contract route remains publicly reachable', async () => {
  const app = buildApp();
  try {
    const res = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().openapi, '3.1.0');
  } finally {
    await app.close();
  }
});
