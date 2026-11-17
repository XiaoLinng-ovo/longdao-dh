import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { createQuote, grantCredits, reserveTask, type TaskSpecification } from '../apps/server/src/modules/billing/service.js';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('commercial billing in a disposable database', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const restoreVerificationSecret = useTestEmailVerificationSecret();
  const previousRedis = process.env.REDIS_URL, previousRequire = process.env.BILLING_REQUIRE_ACCOUNT;
  delete process.env.REDIS_URL; process.env.BILLING_REQUIRE_ACCOUNT = 'true';
  const app = buildApp();
  app.log.level = 'silent';
  async function fixture(credits = 100, operator = false) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Billing isolated fixture']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Billing isolated fixture']);
      await client.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, `${id}@billing.invalid`, 'Billing fixture', 'sha256$' + createHash('sha256').update('test-password').digest('hex')]);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [id, workspaceId]);
      await client.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'team',now()+interval '30 days')", [organizationId, id]);
      if (operator) await client.query('INSERT INTO platform_billing_operators(user_id) VALUES($1)', [id]);
      if (credits) await grantCredits(client, { organizationId, workspaceId, actorId: id, credits, kind: 'gift', key: 'fixture', note: 'Test grant' });
    });
    return { id, workspaceId, organizationId, token: (await createSession(id, workspaceId)).token };
  }
  type Customer = Awaited<ReturnType<typeof fixture>>;
  async function call(user: Customer, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, expected = 200) {
    const response = await app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${user.token}` }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, expected, response.body);
    return response.json().data;
  }
  async function quote(user: Customer, spec: TaskSpecification) { return withTransaction(client => createQuote(client, user, spec)); }
  async function reserve(user: Customer, spec: TaskSpecification, quoteId: string) {
    return withTransaction(async client => {
      const taskId = randomUUID();
      await client.query('INSERT INTO generation_tasks(id,workspace_id,task_type,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$6,$4::jsonb,$5)', [taskId, user.workspaceId, spec.type, JSON.stringify(spec.parameters ?? {}), user.id, taskId]);
      await reserveTask(client, user, taskId, spec, quoteId); return taskId;
    });
  }
  async function balance(user: Customer) {
    return (await query('SELECT sum(available)::int AS available,sum(reserved)::int AS reserved,sum(consumed)::int AS consumed FROM billing_grants WHERE organization_id=$1', [user.organizationId]))!.rows[0];
  }
  try {
    const operator = await fixture(0, true), customer = await fixture(), outsider = await fixture();
    await t.test('platform authorization is independent of legacy workspace admin role', async () => {
      await call(customer, 'GET', 'platform-billing', undefined, 403);
      await call(operator, 'GET', 'platform-billing');
      const view = await call(customer, 'GET', 'billing');
      assert.equal(view.isPlatformOperator, false);
      assert.ok(view.ledger.every((row: { note: string }) => row.note === 'Test grant'));
      await call(customer, 'POST', 'settings/test', { target: 'storage' }, 403);
      await call(customer, 'PUT', 'settings/api-credentials/doubao_search', {}, 403);
      await call(customer, 'PATCH', 'settings/api-credentials', { values: {} }, 403);
    });
    await t.test('quotes bind tenant, parameters, expiry and single use', async () => {
      const spec = { type: 'storyboard', parameters: { key: 'bound' } }, q = await quote(customer, spec);
      await assert.rejects(reserve(outsider, spec, q.id), /报价已失效/);
      await assert.rejects(reserve(customer, { ...spec, parameters: { key: 'changed' } }, q.id), { code: 'BILLING_QUOTE_MISMATCH' });
      const task = await reserve(customer, spec, q.id);
      await assert.rejects(reserve(customer, spec, q.id), /报价已使用/);
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [task]);
      const expired = await quote(customer, spec);
      await query("UPDATE billing_quotes SET expires_at=now()-interval '1 minute' WHERE id=$1", [expired.id]);
      await assert.rejects(reserve(customer, spec, expired.id), /报价已失效/);
      assert.deepEqual(await balance(customer), { available: 100, reserved: 0, consumed: 0 });
    });
    await t.test('concurrent reservations cannot overspend or exceed plan concurrency', async () => {
      const low = await fixture(30), spec = { type: 'product-video' };
      const quotes = await Promise.all([quote(low, spec), quote(low, spec)]);
      const results = await Promise.allSettled(quotes.map(q => reserve(low, spec, q.id)));
      assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
      assert.deepEqual(await balance(low), { available: 0, reserved: 30, consumed: 0 });
      const single = await fixture(100);
      await query("UPDATE billing_accounts SET plan_code='trial' WHERE organization_id=$1", [single.organizationId]);
      const small = { type: 'storyboard' }, first = await quote(single, small), second = await quote(single, small);
      await reserve(single, small, first.id);
      await assert.rejects(reserve(single, small, second.id), /进行中任务已达上限/);
    });
    await t.test('gift is allocated first; delivery settles only verified outputs and replay is harmless', async () => {
      const owner = await fixture(20);
      await withTransaction(client => grantCredits(client, { ...owner, actorId: owner.id, credits: 100, kind: 'paid', key: 'paid', note: 'Paid fixture' }));
      const spec = { type: 'batch-fission', parameters: { count: 3 } }, q = await quote(owner, spec), task = await reserve(owner, spec, q.id);
      await withTransaction(async client => {
        const asset = (await client.query("INSERT INTO assets(workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,'test',$2,'video','video/mp4',1,'ready') RETURNING id", [owner.workspaceId, randomUUID()])).rows[0];
        await client.query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,1,$3)', [owner.workspaceId, task, [asset.id]]);
        await client.query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [task]);
        await client.query("SELECT billing_finish_reservation($1,30,'replay')", [task]);
      });
      assert.deepEqual(await balance(owner), { available: 90, reserved: 0, consumed: 30 });
      const grants = (await query('SELECT kind,consumed FROM billing_grants WHERE organization_id=$1 ORDER BY kind', [owner.organizationId]))!.rows;
      assert.deepEqual(grants, [{ kind: 'gift', consumed: 20 }, { kind: 'paid', consumed: 10 }]);
      assert.equal((await query("SELECT count(*)::int AS n FROM billing_ledger WHERE task_id=$1 AND entry_type='settle'", [task]))!.rows[0].n, 1);
      await assert.rejects(query('DELETE FROM billing_ledger WHERE task_id=$1', [task])!, /append only/);
    });
    await t.test('known failures release; timeout stays pending until explicit audited reconciliation', async () => {
      const owner = await fixture(100), spec = { type: 'storyboard' };
      const q = await quote(owner, spec), task = await reserve(owner, spec, q.id);
      await query("UPDATE generation_tasks SET status='failed',error_code='AI_PROVIDER_NOT_CONFIGURED' WHERE id=$1", [task]);
      assert.deepEqual(await balance(owner), { available: 100, reserved: 0, consumed: 0 });
      const next = await quote(owner, spec), timed = await reserve(owner, spec, next.id);
      await query("UPDATE generation_tasks SET status='running',started_at=now()-interval '2 hours',timeout_seconds=1,max_retries=5 WHERE id=$1", [timed]);
      const sweep = await sweepTimedOutGenerationTasks();
      assert.equal(sweep.result.retried, 0); assert.equal(sweep.result.failed, 1);
      assert.deepEqual(await balance(owner), { available: 90, reserved: 10, consumed: 0 });
      const reservation = (await query('SELECT id,status FROM billing_reservations WHERE task_id=$1', [timed]))!.rows[0];
      assert.equal(reservation.status, 'pending');
      await call(owner, 'POST', `generation-tasks/${timed}/retry`, {}, 409);
      await call(owner, 'POST', `platform-billing/reservations/${reservation.id}/reconcile`, { chargeCredits: 0, note: 'forged' }, 403);
      await call(operator, 'POST', `platform-billing/reservations/${reservation.id}/reconcile`, { chargeCredits: 11, note: 'over quote' }, 400);
      await call(operator, 'POST', `platform-billing/reservations/${reservation.id}/reconcile`, { chargeCredits: 0, note: 'Confirmed not delivered' });
      await call(operator, 'POST', `platform-billing/reservations/${reservation.id}/reconcile`, { chargeCredits: 0, note: 'Replay' });
      assert.deepEqual(await balance(owner), { available: 100, reserved: 0, consumed: 0 });
    });
    await t.test('unknown network outcomes and empty text deliveries never silently release or charge', async () => {
      const owner = await fixture(100), spec = { type: 'storyboard' };
      for (const outcome of ['ECONNRESET', 'AI_PROVIDER_NETWORK_ERROR', 'ASYNC_UNAVAILABLE', 'empty', 'null']) {
        const q = await quote(owner, spec), task = await reserve(owner, spec, q.id);
        if (['empty', 'null'].includes(outcome)) {
          await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)', [owner.workspaceId, task, JSON.stringify({ aiStructuredOutput: outcome === 'empty' ? {} : null })]);
          await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [task]);
        } else {
          await query("UPDATE generation_tasks SET status='failed',error_code=$2 WHERE id=$1", [task, outcome]);
        }
        const row = (await query('SELECT id,status FROM billing_reservations WHERE task_id=$1', [task]))!.rows[0];
        assert.equal(row.status, outcome === 'ASYNC_UNAVAILABLE' ? 'released' : 'pending');
        if (row.status === 'pending') await call(operator, 'POST', `platform-billing/reservations/${row.id}/reconcile`, { chargeCredits: 0, note: 'No deliverable confirmed' });
        assert.deepEqual(await balance(owner), { available: 100, reserved: 0, consumed: 0 });
      }
    });
    await t.test('manual payment requires a second actor, exact amount and unique reference; replay grants once', async () => {
      const created = await call(operator, 'POST', 'platform-billing/products', { name: 'Test standard package', priceFen: 9900, credits: 200, planCode: 'standard', durationDays: 30, enabled: true });
      const body = { productId: created.id, idempotencyKey: randomUUID() };
      const first = await call(customer, 'POST', 'billing/orders', body);
      assert.equal((await call(customer, 'POST', 'billing/orders', body)).id, first.id);
      await call(operator, 'PATCH', `platform-billing/products/${created.id}`, { enabled: false });
      const reviewed = { decision: 'approved', reference: 'receipt-001', amountFen: 9900, note: 'Verified bank receipt' };
      const self = await fixture(0, true);
      await call(operator, 'PATCH', `platform-billing/products/${created.id}`, { enabled: true });
      const ownOrder = await call(self, 'POST', 'billing/orders', { productId: created.id, idempotencyKey: randomUUID() });
      await call(self, 'POST', `platform-billing/orders/${ownOrder.id}/review`, reviewed, 403);
      await call(operator, 'POST', `platform-billing/orders/${first.id}/review`, { ...reviewed, amountFen: 1 }, 400);
      await call(operator, 'POST', `platform-billing/orders/${first.id}/review`, reviewed);
      await call(operator, 'POST', `platform-billing/orders/${first.id}/review`, reviewed);
      assert.deepEqual(await balance(customer), { available: 300, reserved: 0, consumed: 0 });
      await call(operator, 'POST', `platform-billing/orders/${ownOrder.id}/review`, reviewed, 409);
      const saved = (await query('SELECT snapshot FROM billing_orders WHERE id=$1', [first.id]))!.rows[0];
      assert.equal(saved.snapshot.priceFen, 9900);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_grants WHERE source_key=$1', [`order:${first.id}`]))!.rows[0].n, 1);
      const otherView = await call(outsider, 'GET', 'billing');
      assert.equal(otherView.orders.length, 0);
    });
    await t.test('new prices do not change outstanding quotes; blank task creation rolls back', async () => {
      const user = await fixture(100), spec = { type: 'storyboard' }, q = await quote(user, spec);
      await call(operator, 'PUT', 'platform-billing/rates', { service: 'storyboard', credits: 20 });
      const task = await reserve(user, spec, q.id);
      assert.deepEqual(await balance(user), { available: 90, reserved: 10, consumed: 0 });
      await call(user, 'POST', `generation-tasks/${task}/complete`, {}, 409);
      await call(user, 'POST', `generation-tasks/${task}/fail`, { errorCode: 'KNOWN_FAILURE' }, 409);
      await call(user, 'POST', `generation-tasks/${task}/cancel`, {});
      const key = randomUUID();
      await call(user, 'POST', 'generation-tasks', { ...spec, idempotencyKey: key, async: true }, 402);
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks WHERE idempotency_key=$1', [key]))!.rows[0].n, 0);
      const fresh = await call(user, 'POST', 'billing/quotes', spec);
      const result = await call(user, 'POST', 'generation-tasks', { ...spec, idempotencyKey: key, quoteId: fresh.id }, 201);
      assert.equal(result.status, 'failed');
      assert.equal(result.errorCode, 'AI_PROVIDER_NOT_CONFIGURED');
      assert.deepEqual(await balance(user), { available: 100, reserved: 0, consumed: 0 });
      assert.equal((await call(user, 'POST', 'generation-tasks', { ...spec, idempotencyKey: key, quoteId: fresh.id })).id, result.id);
      await call(user, 'POST', 'fission-pipeline/speech-test', {}, 403);
    });
    await t.test('direct registration preserves billing enrollment; passwords upgrade on legacy login', async () => {
      const email = 'direct@billing.invalid';
      const verificationCode = await createRegistrationVerificationCode(email);
      const payload = { email, password: 'test-password', verificationCode };
      const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload });
      assert.equal(registered.statusCode, 200, registered.body);
      const reuse = await app.inject({ method: 'POST', url: '/api/auth/register', payload });
      assert.equal(reuse.statusCode, 409);
      const account = (await query('SELECT a.subscription_until FROM billing_accounts a JOIN users u ON u.id=a.owner_user_id WHERE u.email=$1', [email]))!.rows[0];
      assert.ok(new Date(account.subscription_until).getTime() <= Date.now());
      const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${customer.id}@billing.invalid`, password: 'test-password' } });
      assert.equal(login.statusCode, 200, login.body);
      assert.ok((await query('SELECT password_hash FROM users WHERE id=$1', [customer.id]))!.rows[0].password_hash.startsWith('scrypt$'));
      assert.ok(!registered.body.includes('password_hash'));
    });
  } finally {
    await app.close();
    await dispose();
    restoreVerificationSecret();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
    if (previousRequire === undefined) delete process.env.BILLING_REQUIRE_ACCOUNT; else process.env.BILLING_REQUIRE_ACCOUNT = previousRequire;
  }
});
