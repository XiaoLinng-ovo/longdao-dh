import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { hashPassword } from '../apps/server/src/infrastructure/password.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { alipayAvailability, resolveAlipayGateway } from '../apps/server/src/modules/billing/alipay.js';
import { storedAlipayMaterial } from '../apps/server/src/modules/billing/alipay-vault.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('administrator payment configuration is encrypted, write-only, guarded and versioned', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const names = ['ALIPAY_ENCRYPTION_KEY', 'ALIPAY_CONFIG_FILE', 'ALIPAY_ENABLED', 'ALIPAY_ENVIRONMENT', 'NODE_ENV', 'REDIS_URL'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.ALIPAY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.ALIPAY_ENVIRONMENT = 'production'; process.env.ALIPAY_ENABLED = 'false';
  delete process.env.ALIPAY_CONFIG_FILE; delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  const password = `Admin-${randomUUID()}`;
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const config = { environment: 'production', appId: '2026111700123456', sellerId: '2088000098765432', privateKey, alipayPublicKey: publicKey,
    mode: 'public-key', keyType: 'PKCS8', notifyUrl: 'https://merchant.invalid/api/payments/alipay/notify', returnUrl: 'https://merchant.invalid/billing' };
  async function fixture(operator: boolean) {
    const id = randomUUID(), workspaceId = randomUUID();
    await withTransaction(async c => {
      const org = (await c.query("INSERT INTO organizations(name) VALUES('Payment vault test') RETURNING id")).rows[0].id;
      await c.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Vault test')", [workspaceId, org]);
      await c.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, `${id}@vault.invalid`, 'Vault test', await hashPassword(password)]);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [id, workspaceId]);
      await c.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
      if (operator) await c.query('INSERT INTO platform_billing_operators(user_id) VALUES($1)', [id]);
    });
    return { id, workspaceId, token: (await createSession(id, null)).token };
  }
  const operator = await fixture(true), outsider = await fixture(false);
  const base = '/api/v1/platform-billing/alipay-config';
  async function call(path = '/', body?: unknown, status = 200, user = operator) {
    const response = await app.inject({ method: body === undefined ? 'GET' : 'POST', url: base + path,
      headers: { authorization: `Bearer ${user.token}` }, ...(body === undefined ? {} : { payload: body }) });
    assert.equal(response.statusCode, status, response.body);
    assert.equal(response.headers['cache-control'], 'no-store, max-age=0');
    for (const secret of [privateKey, publicKey, password, config.appId, config.sellerId, config.notifyUrl]) assert.ok(!response.body.includes(secret), 'response leaked configuration');
    return response.json();
  }
  let version = '';
  try {
    await t.test('requires login and separate billing permission even for platform administrators', async () => {
      assert.equal((await app.inject({ method: 'GET', url: base + '/' })).statusCode, 401);
      await call('/', undefined, 403, outsider);
      await call('/versions', { config, adminPassword: password }, 403, outsider);
    });
    await t.test('wrong passwords and malformed keys fail without echoing inputs', async () => {
      await call('/versions', { config, adminPassword: 'wrong' }, 403);
      await call('/versions', { config: { ...config, privateKey: 'invalid' }, adminPassword: password }, 400);
      assert.equal((await query('SELECT count(*)::int AS total FROM billing_alipay_configs'))!.rows[0].total, 0);
    });
    await t.test('saving is encrypted, audited and does not enable payment', async () => {
      version = (await call('/versions', { config, adminPassword: password })).data.version;
      const row = (await query('SELECT * FROM billing_alipay_configs WHERE version=$1', [version]))!.rows[0];
      for (const value of Object.values(config)) assert.ok(!JSON.stringify(row).includes(value), `plaintext stored: ${value.slice(0, 20)}`);
      assert.deepEqual(await storedAlipayMaterial(version), config);
      assert.equal((await alipayAvailability()).enabled, false);
      assert.equal((await query("SELECT count(*)::int AS total FROM audit_logs WHERE action='billing.alipay.config.create'"))!.rows[0].total, 1);
      const status = (await call()).data; assert.equal(status.versions.length, 1); assert.equal(status.enabled, false);
    });
    await t.test('activation requires password, valid selected version and concurrency revision', async () => {
      await call('/activation', { activeVersion: version, enabled: true, revision: 0, adminPassword: 'wrong' }, 403);
      await call('/activation', { activeVersion: null, enabled: true, revision: 0, adminPassword: password }, 400);
      await call('/activation', { activeVersion: version, enabled: true, revision: 0, adminPassword: password });
      assert.equal((await alipayAvailability()).enabled, true);
      assert.equal((await resolveAlipayGateway()).config.version, version);
      await call('/activation', { activeVersion: version, enabled: false, revision: 0, adminPassword: password }, 409);
      assert.equal((await alipayAvailability()).enabled, true);
    });
    await t.test('cookie writes require CSRF even with a permitted Origin', async () => {
      const headers = { cookie: `ld_session=${operator.token}; ld_csrf=test-csrf`, origin: 'http://localhost:5173' };
      const payload = { activeVersion: version, enabled: false, revision: 1, adminPassword: password };
      assert.equal((await app.inject({ method: 'POST', url: base + '/activation', headers, payload })).statusCode, 403);
      assert.equal((await app.inject({ method: 'POST', url: base + '/activation', headers: { ...headers, 'x-csrf-token': 'test-csrf' }, payload })).statusCode, 200);
    });
    await t.test('disabled checkout preserves historical gateway and immutable versions', async () => {
      assert.equal((await alipayAvailability()).enabled, false);
      assert.equal((await resolveAlipayGateway(version)).config.appId, config.appId);
      await assert.rejects(query('UPDATE billing_alipay_configs SET ciphertext=$2 WHERE version=$1', [version, 'tampered']), /ALIPAY_CONFIG_IMMUTABLE/);
      await assert.rejects(query('DELETE FROM billing_alipay_configs WHERE version=$1', [version]), /ALIPAY_CONFIG_IMMUTABLE/);
      const next = (await call('/versions', { config, adminPassword: password })).data.version;
      assert.notEqual(next, version); assert.equal((await resolveAlipayGateway(version)).config.version, version);
    });
    await t.test('missing or incorrect master key fails closed and status never returns ciphertext', async () => {
      const key = process.env.ALIPAY_ENCRYPTION_KEY;
      process.env.ALIPAY_ENCRYPTION_KEY = 'invalid';
      await call('/versions', { config, adminPassword: password }, 503);
      await call('/activation', { activeVersion: version, enabled: true, revision: 2, adminPassword: password }, 503);
      assert.equal((await call()).data.vaultReady, false);
      process.env.ALIPAY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
      await call('/activation', { activeVersion: version, enabled: true, revision: 2, adminPassword: password }, 503);
      process.env.ALIPAY_ENCRYPTION_KEY = key;
      const response = await call(); assert.ok(!JSON.stringify(response).includes('ciphertext'));
    });
    await t.test('changing runtime environment cannot reuse stored merchant configuration', async () => {
      process.env.ALIPAY_ENVIRONMENT = 'sandbox';
      try { await assert.rejects(resolveAlipayGateway(version), /支付环境与商户配置不一致/); }
      finally { process.env.ALIPAY_ENVIRONMENT = 'production'; }
      assert.equal((await resolveAlipayGateway(version)).config.version, version);
    });
    await t.test('production transport rejects HTTP without explicitly trusted TLS proxy', async () => {
      const env = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
      try { await call('/', undefined, 403); } finally { if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env; }
    });
    await t.test('five failed reauth attempts are durably rate limited', async () => {
      for (let i = 0; i < 5; i++) await call('/versions', { config, adminPassword: 'wrong' }, 403);
      await call('/versions', { config, adminPassword: password }, 429);
      assert.equal((await query('SELECT failures FROM billing_alipay_auth_guards WHERE user_id=$1', [operator.id]))!.rows[0].failures, 5);
    });
  } finally {
    await app.close(); await dispose();
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
});
