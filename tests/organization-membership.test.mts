import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { loadRootEnv } from '../apps/server/src/infrastructure/load-env.js';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { billingTestDatabase } from './billing-test-database.mts';

await loadRootEnv();
process.env.WEB_ORIGIN ??= 'http://127.0.0.1:5173';

const cleanup = {
  organizationIds: new Set<string>(),
  workspaceIds: new Set<string>(),
  brandIds: new Set<string>(),
  userIds: new Set<string>(),
  emails: new Set<string>(),
};

const app = buildApp();
let disposeDatabase: (() => Promise<void>) | undefined;

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

async function makeAdminContext(role: string = 'platform_admin') {
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const email = `${userId}@test.local`;

  cleanup.organizationIds.add(organizationId);
  cleanup.workspaceIds.add(workspaceId);
  cleanup.userIds.add(userId);
  cleanup.emails.add(email);

  await query('INSERT INTO organizations (id, name) VALUES ($1, $2)', [organizationId, '测试组织']);
  await query('INSERT INTO workspaces (id, organization_id, name, timezone) VALUES ($1, $2, $3, $4)', [workspaceId, organizationId, '测试空间', 'Asia/Shanghai']);
  await query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)', [userId, email, role === 'platform_admin' ? '测试管理员' : '测试用户']);
  await query('INSERT INTO memberships (id, user_id, workspace_id, role) VALUES ($1, $2, $3, $4)', [membershipId, userId, workspaceId, role]);

  const token = randomBytes(32).toString('base64url');
  await query('INSERT INTO sessions (user_id, workspace_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)', [userId, workspaceId, sha256(token), new Date(Date.now() + 3600_000)]);

  return { organizationId, workspaceId, userId, membershipId, email, token, cookie: `ld_session=${encodeURIComponent(token)}` };
}

function writeHeaders(cookie: string) {
  return { cookie: `${cookie}; ld_csrf=membership-test`, 'x-csrf-token': 'membership-test' };
}

function readHeaders(cookie: string) {
  return { cookie };
}

before(async () => {
  disposeDatabase = await billingTestDatabase();
  await query('SELECT 1');
});

after(async () => {
  const orgIds = Array.from(cleanup.organizationIds);
  const workspaceIds = Array.from(cleanup.workspaceIds);
  const brandIds = Array.from(cleanup.brandIds);
  const userIds = Array.from(cleanup.userIds);
  const emails = Array.from(cleanup.emails);

  if (workspaceIds.length) {
    await query('DELETE FROM audit_logs WHERE workspace_id = ANY($1::uuid[])', [workspaceIds]);
    await query('DELETE FROM idempotency_records WHERE workspace_id = ANY($1::uuid[])', [workspaceIds]);
    await query('DELETE FROM memberships WHERE workspace_id = ANY($1::uuid[])', [workspaceIds]);
  }
  if (userIds.length) {
    await query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [userIds]);
  }
  if (workspaceIds.length) {
    await query('DELETE FROM workspace_brands WHERE workspace_id = ANY($1::uuid[])', [workspaceIds]);
  }
  if (emails.length) {
    await query('DELETE FROM users WHERE email = ANY($1::text[])', [emails]);
  }
  if (workspaceIds.length) {
    await query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [workspaceIds]);
  }
  if (orgIds.length) {
    await query('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgIds]);
  }

  await app.close();
  await disposeDatabase?.();
});

test('retired creator roles cannot be assigned to members or recreated', async () => {
  const { workspaceId, cookie, membershipId } = await makeAdminContext();
  const created = await app.inject({
    method: 'POST', url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie), payload: { email: 'retired-role@test.local', role: 'creator' },
  });
  assert.equal(created.statusCode, 400);
  const updated = await app.inject({
    method: 'PATCH', url: `/api/v1/workspaces/${workspaceId}/members/${membershipId}`,
    headers: writeHeaders(cookie), payload: { role: 'creator' },
  });
  assert.equal(updated.statusCode, 400);
  const role = await app.inject({
    method: 'POST', url: '/api/v1/roles', headers: writeHeaders(cookie),
    payload: { code: 'creator', name: 'Legacy' },
  });
  assert.equal(role.statusCode, 400);
  assert.equal(role.json().error?.code, 'ROLE_RETIRED');
  assert.equal((await query('SELECT 1 FROM users WHERE email = $1', ['retired-role@test.local']))?.rowCount, 0);
});

test('GET /api/v1/workspaces/:id/members requires authentication', async () => {
  const { workspaceId } = await makeAdminContext();
  const response = await app.inject({ method: 'GET', url: `/api/v1/workspaces/${workspaceId}/members` });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error?.code, 'UNAUTHENTICATED');
});

test('GET members returns 403 for non-admin roles', async () => {
  const { workspaceId, cookie } = await makeAdminContext('brand_operator');
  const response = await app.inject({ method: 'GET', url: `/api/v1/workspaces/${workspaceId}/members`, headers: readHeaders(cookie) });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error?.code, 'FORBIDDEN');
});

test('GET members lists workspace members', async () => {
  const { workspaceId, cookie, membershipId, userId } = await makeAdminContext();
  const response = await app.inject({ method: 'GET', url: `/api/v1/workspaces/${workspaceId}/members`, headers: readHeaders(cookie) });
  assert.equal(response.statusCode, 200);
  const payload = response.json();
  const items = payload.data.items;
  assert.ok(Array.isArray(items));
  assert.ok(items.some((item: { id: string }) => item.id === membershipId));
  assert.ok(items.some((item: { userId: string }) => item.userId === userId));
});

test('POST members creates a membership and a placeholder user', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const email = `member.${workspaceId}@test.local`;
  cleanup.emails.add(email);

  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie),
    payload: { email, role: 'brand_operator' },
  });

  assert.equal(response.statusCode, 201);
  const member = response.json().data;
  assert.equal(member.userEmail, email);
  assert.equal(member.role, 'brand_operator');
  assert.equal(member.workspaceId, workspaceId);
});

test('POST members rejects a duplicate membership with 409', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const email = `member.${workspaceId}@test.local`;
  cleanup.emails.add(email);

  const first = await app.inject({
    method: 'POST',
    url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie),
    payload: { email, role: 'brand_operator' },
  });
  assert.equal(first.statusCode, 201);

  const second = await app.inject({
    method: 'POST',
    url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie),
    payload: { email, role: 'reviewer' },
  });
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().error?.code, 'MEMBERSHIP_EXISTS');
});

test('PATCH members updates the membership role', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const email = `member.${workspaceId}@test.local`;
  cleanup.emails.add(email);

  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie),
    payload: { email, role: 'brand_operator' },
  });
  const membershipId = created.json().data.id;

  const updated = await app.inject({
    method: 'PATCH',
    url: `/api/v1/workspaces/${workspaceId}/members/${membershipId}`,
    headers: writeHeaders(cookie),
    payload: { role: 'reviewer' },
  });

  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().data.role, 'reviewer');
});

test('PATCH refuses to demote the last platform administrator', async () => {
  const { workspaceId, cookie, membershipId } = await makeAdminContext();
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/v1/workspaces/${workspaceId}/members/${membershipId}`,
    headers: writeHeaders(cookie),
    payload: { role: 'brand_operator' },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error?.code, 'CANNOT_DEMOTE_LAST_ADMIN');
});

test('DELETE members removes a membership', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const email = `member.${workspaceId}@test.local`;
  cleanup.emails.add(email);

  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/workspaces/${workspaceId}/members`,
    headers: writeHeaders(cookie),
    payload: { email, role: 'brand_operator' },
  });
  const membershipId = created.json().data.id;

  const removed = await app.inject({
    method: 'DELETE',
    url: `/api/v1/workspaces/${workspaceId}/members/${membershipId}`,
    headers: writeHeaders(cookie),
  });

  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().data.deleted, true);
});

test('POST /api/v1/brands creates a brand owned by the workspace', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/brands',
    headers: writeHeaders(cookie),
    payload: { name: '契约测试品牌', metadata: { industry: '测试' } },
  });

  assert.equal(response.statusCode, 201);
  const brand = response.json().data;
  assert.equal(brand.name, '契约测试品牌');
  assert.equal(brand.workspaceId, workspaceId);
  assert.ok(brand.id);
  cleanup.brandIds.add(brand.id);
});

test('POST /api/v1/brands requires a name', async () => {
  const { cookie } = await makeAdminContext();
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/brands',
    headers: writeHeaders(cookie),
    payload: { name: '' },
  });
  assert.equal(response.statusCode, 400);
});

test('GET /api/v1/brands lists only the workspace brand', async () => {
  const { workspaceId, cookie } = await makeAdminContext();
  const brandId = randomUUID();
  cleanup.brandIds.add(brandId);
  await query('INSERT INTO brands (id, name, metadata) VALUES ($1, $2, $3::jsonb)', [brandId, '空间品牌', '{"source":"test"}']);
  await query('INSERT INTO workspace_brands (workspace_id, brand_id) VALUES ($1, $2)', [workspaceId, brandId]);

  const response = await app.inject({ method: 'GET', url: '/api/v1/brands', headers: readHeaders(cookie) });
  assert.equal(response.statusCode, 200);
  const items = response.json().data.items as Array<{ id: string; name: string }>;
  assert.ok(items.some((item) => item.id === brandId && item.name === '空间品牌'));
});

test('DELETE refuses to remove the authenticated admin themselves', async () => {
  const { workspaceId, cookie, membershipId } = await makeAdminContext();
  const response = await app.inject({
    method: 'DELETE',
    url: `/api/v1/workspaces/${workspaceId}/members/${membershipId}`,
    headers: writeHeaders(cookie),
  });

  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error?.code, 'CANNOT_REMOVE_SELF');
});
