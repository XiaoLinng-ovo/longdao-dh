import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('self-service signup, enterprise governance and isolation', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async t => {
  const dispose = await billingTestDatabase(), restore = useTestEmailVerificationSecret();
  const app = buildApp(); app.log.level = 'silent';
  const password = 'Self-Service-Test-123';
  let ip = 1;
  async function call(method: any, path: string, payload?: any, token = '', status = 200, headers = {}) {
    const response = await app.inject({ method, url: '/api/' + path, ...(payload === undefined ? {} : { payload }), headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, remoteAddress: '192.0.2.' + ip++ });
    assert.equal(response.statusCode, status, response.body); return response;
  }
  async function signup(label: string) {
    const email = label + '@self-service.test';
    await createRegistrationVerificationCode(email);
    const response = await call('POST', 'auth/register', { email, password, verificationCode: '123456', displayName: label });
    return { id: response.json().data.user.id as string, email, token: response.cookies.find(c => c.name === 'ld_session')!.value };
  }
  const membership = async (id: string, workspace: string) => (await query('SELECT id,role,status FROM memberships WHERE user_id=$1 AND workspace_id=$2', [id, workspace]))!.rows[0];
  const initial = (await query('SELECT (SELECT count(*)::int FROM organizations) organizations,(SELECT count(*)::int FROM billing_accounts) billing'))!.rows[0];
  try {
    await t.test('signup only creates verified account, cannot forge platform roles or create workspaces', async () => {
      await call('POST', 'auth/register', { email: 'unverified@self-service.test', password, verificationCode: '000000' }, '', 400);
      await createRegistrationVerificationCode('forged@self-service.test');
      const forged = await call('POST', 'auth/register', { email: 'forged@self-service.test', password, verificationCode: '123456', role: 'platform_admin' });
      assert.equal(forged.json().data.user.role, null);
      assert.equal((await query('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1', [forged.json().data.user.id]))!.rows[0].n, 0);
      const account = await signup('unassigned');
      const me = (await call('GET', 'auth/me', undefined, account.token)).json().data;
      assert.equal(me.workspaceId, null); assert.equal(me.role, null); assert.equal(me.isPlatformAdmin, false);
      assert.equal((await query('SELECT count(*)::int n FROM organizations'))!.rows[0].n, initial.organizations);
      assert.equal((await query('SELECT count(*)::int n FROM billing_accounts'))!.rows[0].n, initial.billing);
      await call('GET', 'auth/account', undefined, account.token);
      await call('GET', 'v1/enterprise', undefined, account.token, 403);
      await call('GET', 'v1/platform/enterprises', undefined, account.token, 403);
      const login = await call('POST', 'auth/login', { email: account.email, password });
      assert.equal(login.json().data.workspaceId, null);
      await call('POST', 'auth/enterprise/create', { name: 'CSRF test' }, '', 403, { cookie: 'ld_session=' + account.token });
      await call('POST', 'auth/enterprise/create', { name: '  ' }, account.token, 400);
    });
    const founder = await signup('founder'), successor = await signup('successor'), outsider = await signup('outsider');
    let workspace = '', organization = '', successorToken = '', outsideWorkspace = '';
    await t.test('concurrent enterprise creation is retry-safe and grants no paid subscription', async () => {
      const results = await Promise.all([1, 2].map(() => call('POST', 'auth/enterprise/create', { name: '自助企业' }, founder.token)));
      workspace = results[0].json().data.workspaceId; organization = results[0].json().data.organizationId;
      assert.equal(results[1].json().data.workspaceId, workspace);
      assert.equal((await membership(founder.id, workspace)).role, 'tenant_admin');
      const billing = (await query('SELECT plan_code,owner_user_id,subscription_until<=now() AS expired FROM billing_accounts WHERE organization_id=$1', [organization]))!.rows[0];
      assert.deepEqual(billing, { plan_code: 'trial', owner_user_id: founder.id, expired: true });
      assert.equal((await call('GET', 'auth/me', undefined, founder.token)).json().data.workspaceId, workspace);
      await call('POST', 'auth/enterprise/create', { name: '重复企业' }, founder.token, 409);
      outsideWorkspace = (await call('POST', 'auth/enterprise/create', { name: '另一企业' }, outsider.token)).json().data.workspaceId;
      await call('PATCH', 'v1/enterprise', { name: '更新后的企业' }, founder.token);
      assert.equal((await call('GET', 'v1/enterprise', undefined, founder.token)).json().data.name, '更新后的企业');
    });
    await t.test('new invitees must verify email and failures commit attempt counters', async () => {
      const email = 'new-invitee@self-service.test';
      const invitation = (await call('POST', 'v1/enterprise/invitations', { email }, founder.token)).json().data;
      const body = { code: invitation.code, password };
      await call('POST', 'auth/enterprise/accept', body, '', 400);
      await createRegistrationVerificationCode(email);
      await call('POST', 'auth/enterprise/accept', { ...body, verificationCode: '000000' }, '', 400);
      assert.equal((await query('SELECT attempts FROM registration_email_verification_codes WHERE email=$1 AND consumed_at IS NULL', [email]))!.rows[0].attempts, 1);
      await call('POST', 'auth/enterprise/accept', { ...body, verificationCode: '123456' });
      assert.equal((await query('SELECT count(*)::int n FROM memberships WHERE workspace_id=$1', [workspace]))!.rows[0].n, 2);
    });
    await t.test('tenant admins invite admins and manage roles without platform intervention', async () => {
      const invitation = (await call('POST', 'v1/enterprise/invitations', { email: successor.email, role: 'tenant_admin' }, founder.token)).json().data;
      const joined = await call('POST', 'auth/enterprise/accept', { code: invitation.code }, successor.token);
      successorToken = joined.cookies.find(c => c.name === 'ld_session')!.value;
      const target = await membership(successor.id, workspace);
      assert.equal(target.role, 'tenant_admin');
      await call('PATCH', 'v1/enterprise/members/' + target.id, { role: 'brand_operator' }, founder.token);
      await call('POST', 'v1/enterprise/invitations', { email: 'no@self-service.test' }, successorToken, 403);
      await call('PATCH', 'v1/enterprise/members/' + target.id, { role: 'tenant_admin' }, founder.token);
      const founderMember = await membership(founder.id, workspace);
      await call('PATCH', 'v1/enterprise/members/' + founderMember.id, { role: 'brand_operator' }, successorToken, 409);
      await call('POST', 'v1/enterprise/leave', {}, founder.token, 409);
      const foreign = await membership(outsider.id, outsideWorkspace);
      await call('PATCH', 'v1/enterprise/members/' + foreign.id, { role: 'brand_operator' }, founder.token, 404);
      await call('POST', 'v1/enterprise/handover', { memberId: foreign.id }, founder.token, 400);
    });
    await t.test('handover atomically transfers admin and subscription owner, leave invalidates old sessions', async () => {
      const target = await membership(successor.id, workspace);
      const staleInvitation = (await call('POST', 'v1/enterprise/invitations', { email: founder.email, role: 'tenant_admin' }, successorToken)).json().data;
      await query("ALTER TABLE audit_logs ADD CONSTRAINT fixture_handover_rollback CHECK (action <> 'enterprise.admin.handover') NOT VALID");
      try {
        await call('POST', 'v1/enterprise/handover', { memberId: target.id }, founder.token, 500);
        assert.equal((await membership(founder.id, workspace)).role, 'tenant_admin');
        assert.equal((await query('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1', [organization]))!.rows[0].owner_user_id, founder.id);
      } finally { await query('ALTER TABLE audit_logs DROP CONSTRAINT fixture_handover_rollback'); }
      await call('POST', 'v1/enterprise/handover', { memberId: target.id }, founder.token);
      assert.ok((await query('SELECT revoked_at FROM enterprise_invitations WHERE id=$1', [staleInvitation.id]))!.rows[0].revoked_at);
      assert.equal((await membership(founder.id, workspace)).role, 'brand_operator');
      assert.equal((await membership(successor.id, workspace)).role, 'tenant_admin');
      assert.equal((await query('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1', [organization]))!.rows[0].owner_user_id, successor.id);
      await call('PATCH', 'v1/enterprise', { name: '无权修改' }, founder.token, 403);
      await call('POST', 'v1/enterprise/leave', {}, successorToken, 409);
      const left = await call('POST', 'v1/enterprise/leave', {}, founder.token);
      await call('GET', 'auth/me', undefined, founder.token, 401);
      const newToken = left.cookies.find(c => c.name === 'ld_session')!.value;
      assert.equal((await call('GET', 'auth/me', undefined, newToken)).json().data.workspaceId, null);
      await call('GET', 'v1/enterprise', undefined, newToken, 403);
      const login = await call('POST', 'auth/login', { email: founder.email, password });
      assert.equal(login.json().data.workspaceId, null);
      await call('POST', 'auth/enterprise/create', { name: '退出后新建企业' }, newToken);
      assert.equal((await query('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1', [organization]))!.rows[0].owner_user_id, successor.id);
    });
    await t.test('disabled memberships, suspended enterprises and platform identities cannot bypass assignment', async () => {
      await query("UPDATE memberships SET status='disabled' WHERE user_id=$1", [outsider.id]);
      await call('POST', 'auth/login', { email: outsider.email, password }, '', 403);
      const nullToken = (await createSession(outsider.id, null)).token;
      await call('POST', 'auth/enterprise/create', { name: '绕过停用' }, nullToken, 401);
      await query("UPDATE organizations SET status='suspended' WHERE id=$1", [organization]);
      await call('POST', 'auth/login', { email: successor.email, password }, '', 403);
      const platform = await signup('platform');
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [platform.id]);
      await call('POST', 'auth/enterprise/create', { name: '不应创建' }, platform.token, 403);
    });
  } finally { await app.close(); await dispose(); restore(); }
});
