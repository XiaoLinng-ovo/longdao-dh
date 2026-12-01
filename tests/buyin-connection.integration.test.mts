import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { registerBuyinConnectionRoutes, resolveConnectedBuyinAuthorization, refreshExpiringBuyinAuthorizations } from '../apps/server/src/modules/buyin-connection.ts';
import { registerPlatformConnectionRoutes } from '../apps/server/src/modules/platform-connections.ts';
import { buildApp } from '../apps/server/src/app.ts';
import type { BuyinSelectedAllianceAdapter } from '../apps/server/src/infrastructure/buyin-selected-alliance/adapter.ts';

test('Baiying connection is workspace-scoped, replay-safe and separate from collector permissions', { skip: !process.env.DATABASE_URL, timeout: 90_000 }, async () => {
  const dispose = await billingTestDatabase();
  const previous = { ...process.env };
  const app = Fastify();
  let exchanges = 0;
  let productSearch = true;
  let failExchange = false;
  let exchangeGate: Promise<void> | undefined;
  let exchangeEntered: (() => void) | undefined;
  const adapter: BuyinSelectedAllianceAdapter = {
    async buildAuthorizationUrl({ state }) { return `https://official.example/authorize?state=${encodeURIComponent(state)}`; },
    async exchangeAuthorizationCode({ code }) {
      exchanges += 1;
      exchangeEntered?.();
      await exchangeGate;
      if (failExchange) throw new Error('access_token=never-log-this-secret');
      assert.equal(code, 'official-code');
      return {
        credentials: { accessToken: 'workspace-secret-token', refreshToken: 'workspace-refresh-token' },
        subject: { type: 'kol', id: '123456789012', displayName: '授权达人' },
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        refreshTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      };
    },
    async verifyCapabilities() { return { productSearch, productDetail: true, sku: false, popularVideos: false }; },
    async refreshCredentials() { return {
      credentials: { accessToken: 'rotated-secret-token' },
      subject: { type: 'kol', id: '123456789012', displayName: '授权达人' },
      accessTokenExpiresAt: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    }; },
    async revokeAuthorization() {},
  };
  try {
    process.env.SETTINGS_ENCRYPTION_KEY = 'buyin-connection-test-key-with-more-than-32-bytes';
    process.env.BUYIN_OAUTH_CALLBACK_URL = 'https://dh.longdaoec.com/api/v1/buyin-connection/callback';
    process.env.BUYIN_WEB_ORIGIN = 'https://dh.longdaoec.com';
    app.addHook('onRequest', async request => { request.requestId = randomUUID(); });
    registerBuyinConnectionRoutes(app, adapter);
    await registerPlatformConnectionRoutes(app);
    const fullApp = buildApp();
    try {
      const invalidCallback = await fullApp.inject({ method: 'GET', url: '/api/v1/buyin-connection/callback?state=invalid&code=must-not-log' });
      assert.equal(invalidCallback.statusCode, 302, invalidCallback.body);
      assert.equal(invalidCallback.headers['referrer-policy'], 'no-referrer');
    } finally { await fullApp.close(); }

    const organization = randomUUID(), workspace = randomUUID(), otherWorkspace = randomUUID();
    const tenant = randomUUID(), employee = randomUUID(), platform = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organization, 'Buyin authorization fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3),($4,$2,$5)',
      [workspace, organization, 'Primary workspace', otherWorkspace, 'Other workspace']);
    for (const [id, label] of [[tenant, 'Tenant'], [employee, 'Employee'], [platform, 'Platform']]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, `${id}@buyin.invalid`, label]);
    }
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator'),($4,$2,'platform_admin')",
      [tenant, workspace, employee, platform]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [platform]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [tenant, otherWorkspace]);
    const tenantSession = await createSession(tenant, workspace);
    const employeeSession = await createSession(employee, workspace);
    const platformSession = await createSession(platform, workspace);
    const tenantHeaders = { authorization: `Bearer ${tenantSession.token}` };
    const otherSession = await createSession(tenant, otherWorkspace);
    const otherHeaders = { authorization: `Bearer ${otherSession.token}` };
    const startState = async () => {
      const result = await app.inject({ method: 'POST', url: '/api/v1/buyin-connection/authorize', headers: tenantHeaders });
      assert.equal(result.statusCode, 200, result.body);
      return new URL(result.json().data.authorizationUrl).searchParams.get('state')!;
    };
    const complete = (value: string) => app.inject({ method: 'GET', url: `/api/v1/buyin-connection/callback?state=${encodeURIComponent(value)}&code=official-code` });

    const denied = await app.inject({ method: 'GET', url: '/api/v1/buyin-connection', headers: { authorization: `Bearer ${employeeSession.token}` } });
    assert.equal(denied.statusCode, 403, denied.body);

    const start = await app.inject({ method: 'POST', url: '/api/v1/buyin-connection/authorize', headers: tenantHeaders });
    assert.equal(start.statusCode, 200, start.body);
    const authorizationUrl = new URL(start.json().data.authorizationUrl);
    const state = authorizationUrl.searchParams.get('state');
    assert.ok(state);
    const transaction = (await query('SELECT state_hash,consumed_at FROM buyin_authorization_transactions WHERE workspace_id=$1', [workspace]))!.rows[0];
    assert.notEqual(transaction.state_hash, state);
    assert.equal(transaction.consumed_at, null);

    const callback = await app.inject({ method: 'GET', url: `/api/v1/buyin-connection/callback?state=${encodeURIComponent(state)}&code=official-code` });
    assert.equal(callback.statusCode, 302, callback.body);
    assert.equal(callback.headers.location, 'https://dh.longdaoec.com/product-selection?buyin=connected');
    assert.equal(exchanges, 1);

    const replay = await app.inject({ method: 'GET', url: `/api/v1/buyin-connection/callback?state=${encodeURIComponent(state)}&code=official-code` });
    assert.equal(replay.statusCode, 302, replay.body);
    assert.equal(replay.headers.location, 'https://dh.longdaoec.com/product-selection?buyin=error');
    assert.equal(exchanges, 1);

    for (const headers of [tenantHeaders, { authorization: `Bearer ${platformSession.token}` }]) {
      const status = await app.inject({ method: 'GET', url: '/api/v1/buyin-connection', headers });
      assert.equal(status.statusCode, 200, status.body);
      assert.equal(status.json().data.status, 'connected');
      assert.equal(status.json().data.maskedSubjectId, '1234****9012');
      assert.equal(JSON.stringify(status.json()).includes('workspace-secret-token'), false);
    }
    const stored = (await query('SELECT credential_ciphertext,credential_iv,credential_auth_tag,capabilities FROM buyin_authorizations WHERE workspace_id=$1', [workspace]))!.rows[0];
    assert.ok(stored.credential_ciphertext && stored.credential_iv && stored.credential_auth_tag);
    assert.equal(JSON.stringify(stored).includes('workspace-secret-token'), false);
    assert.equal(stored.capabilities.productSearch, true);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/buyin-connection', headers: otherHeaders })).json().data.status, 'disconnected');
    await assert.rejects(resolveConnectedBuyinAuthorization(otherWorkspace), /REQUIRED/);
    assert.equal((await resolveConnectedBuyinAuthorization(workspace)).subjectId, '123456789012');

    const connectionId = (await query('SELECT platform_connection_id FROM buyin_authorizations WHERE workspace_id=$1', [workspace]))!.rows[0].platform_connection_id;
    for (const headers of [tenantHeaders, { authorization: `Bearer ${employeeSession.token}` }]) {
      const list = await app.inject({ method: 'GET', url: '/api/v1/platform-connections', headers });
      assert.equal(list.statusCode, 200, list.body);
      assert.equal(list.json().data.items.some((item: { id: string }) => item.id === connectionId), false);
      for (const suffix of ['sync-status', 'refresh-authorized', 'revoke', 'sync', 'sync-materials', 'orders/sync']) {
        const response = await app.inject({ method: suffix === 'sync-status' ? 'GET' : 'POST', url: `/api/v1/platform-connections/${connectionId}/${suffix}`, headers });
        assert.equal(response.statusCode, 404, response.body);
      }
    }
    assert.deepEqual(await refreshExpiringBuyinAuthorizations(20, adapter), { scanned: 1, refreshed: 1, failed: 0 });
    assert.equal((await resolveConnectedBuyinAuthorization(workspace)).credentials.accessToken, 'rotated-secret-token');

    // Failed reauthorization leaves the previous valid connection untouched.
    failExchange = true;
    await complete(await startState());
    failExchange = false;
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/buyin-connection', headers: tenantHeaders })).json().data.status, 'connected');
    assert.equal((await query('SELECT auth_state FROM platform_connections WHERE id=$1', [connectionId]))!.rows[0].auth_state, 'authorized');

    const disconnected = await app.inject({ method: 'DELETE', url: '/api/v1/buyin-connection', headers: tenantHeaders });
    assert.equal(disconnected.statusCode, 200, disconnected.body);
    assert.equal(disconnected.json().data.status, 'disconnected');
    const revoked = (await query('SELECT status,credential_ciphertext FROM buyin_authorizations WHERE workspace_id=$1', [workspace]))!.rows[0];
    assert.deepEqual(revoked, { status: 'revoked', credential_ciphertext: null });
    await assert.rejects(resolveConnectedBuyinAuthorization(workspace), /REQUIRED/);

    productSearch = false;
    const missing = await complete(await startState());
    assert.equal(missing.headers.location, 'https://dh.longdaoec.com/product-selection?buyin=permission_missing');
    await assert.rejects(resolveConnectedBuyinAuthorization(workspace), /REQUIRED/);
    productSearch = true;

    // Disconnect invalidates a callback already exchanging its authorization code.
    let release: () => void = () => {};
    exchangeGate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { exchangeEntered = resolve; });
    const pendingState = await startState();
    const pendingCallback = complete(pendingState);
    await entered;
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/v1/buyin-connection', headers: tenantHeaders })).statusCode, 200);
    release();
    assert.equal((await pendingCallback).headers.location, 'https://dh.longdaoec.com/product-selection?buyin=error');
    exchangeGate = undefined; exchangeEntered = undefined;
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/buyin-connection', headers: tenantHeaders })).json().data.status, 'disconnected');

    const expiredState = await startState();
    await query("UPDATE buyin_authorization_transactions SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1", [workspace]);
    const calls = exchanges;
    assert.equal((await complete(expiredState)).headers.location, 'https://dh.longdaoec.com/product-selection?buyin=error');
    assert.equal(exchanges, calls);

    const revokedActorState = await startState();
    await query("UPDATE memberships SET role='brand_operator' WHERE user_id=$1 AND workspace_id=$2", [tenant, workspace]);
    await complete(revokedActorState);
    assert.equal(exchanges, calls);
    const auditText = JSON.stringify((await query('SELECT * FROM audit_logs WHERE workspace_id=$1', [workspace]))!.rows);
    assert.equal(auditText.includes('never-log-this-secret'), false);
    assert.equal(auditText.includes('workspace-secret-token'), false);
  } finally {
    await app.close();
    process.env = previous;
    await dispose();
  }
});
