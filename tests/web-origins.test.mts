import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWebOriginPolicy, isQuickTunnelOrigin } from '../apps/server/src/infrastructure/web-origins.js';

test('runtime origins accept only a single exact HTTPS Quick Tunnel origin', () => {
  assert.equal(isQuickTunnelOrigin('https://test-site-example.trycloudflare.com'), true);
  for (const value of [undefined, '*', 'https://*.trycloudflare.com', 'http://test.trycloudflare.com',
    'https://test.trycloudflare.com:443', 'https://test.trycloudflare.com/', 'https://test.trycloudflare.com.evil.test',
    'https://evil@test.trycloudflare.com', 'https://test.trycloudflare.com/path', 'https://test.trycloudflare.com?x=1',
    'https://test.trycloudflare.com\n', 'https://localhost', 'https://example.com']) assert.equal(isQuickTunnelOrigin(value), false, String(value));
});

test('a running origin policy picks up changes and fails closed on missing or invalid configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-test-origins-')), path = join(dir, 'origin.json');
  try {
    const allowed = createWebOriginPolicy(['http://localhost:5173'], path);
    const first = 'https://first-test-site.trycloudflare.com', second = 'https://second-test-site.trycloudflare.com';
    assert.equal(allowed('http://localhost:5173'), true); assert.equal(allowed(first), false);
    const register = (origin: unknown) => { const next = path + '.tmp'; writeFileSync(next, JSON.stringify({ origin })); renameSync(next, path); };
    register(first); assert.equal(allowed(first), true); assert.equal(allowed(second), false);
    register(second); assert.equal(allowed(first), false); assert.equal(allowed(second), true);
    register('*'); assert.equal(allowed(second), false);
    writeFileSync(path, '{invalid'); assert.equal(allowed(second), false);
    writeFileSync(path, ' '.repeat(4097)); assert.equal(allowed(second), false);
    rmSync(path); assert.equal(allowed(second), false); assert.equal(allowed('http://localhost:5173'), true);
  } finally { rmSync(dir, { recursive: true }); }
});
