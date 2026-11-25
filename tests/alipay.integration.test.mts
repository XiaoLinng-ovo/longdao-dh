import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { PaymentService } from '../apps/server/src/modules/billing/payments.js';
import { createQuote, reserveTask } from '../apps/server/src/modules/billing/service.js';
import { previousBillDate, reconcileAlipay } from '../apps/server/src/modules/billing/reconciliation.js';
import type { AlipayConfig, AlipayResult } from '../apps/server/src/modules/billing/alipay.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('Alipay money lifecycle in a disposable database', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const config: AlipayConfig = { version: 'test-v1', environment: 'production', appId: '2026111700000001', sellerId: '2088000000000001',
    privateKeyPath: '', notifyUrl: 'https://example.invalid/api/payments/alipay/notify', returnUrl: 'https://example.invalid/billing' };
  const calls: Array<{ method: string; content: Record<string, unknown> }> = [];
  let respond = async (_method: string, _content: Record<string, unknown>): Promise<AlipayResult> => ({ code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST' });
  const service = new PaymentService(version => ({ config: { ...config, version: version ?? config.version },
    verify: p => p.sign === 'valid', checkout: order => `https://openapi.alipay.com/gateway.do?order=${order}`,
    execute: async (method, content) => { calls.push({ method, content }); return respond(method, content); } }));
  const app = buildApp({ paymentService: service }); app.log.level = 'silent';
  async function fixture(operator = false) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Alipay isolated test']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Alipay isolated test']);
      await c.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, `${id}@payment.invalid`, 'Payment fixture', 'not-a-login']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [id, workspaceId]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')", [organizationId, id]);
      if (operator) {
        await c.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
        await c.query('INSERT INTO platform_billing_operators(user_id) VALUES($1)', [id]);
      }
    });
    return { id, workspaceId, organizationId, token: (await createSession(id, workspaceId)).token };
  }
  type User = Awaited<ReturnType<typeof fixture>>;
  async function call(user: User, method: 'GET' | 'POST', path: string, payload?: unknown, expected = 200) {
    const r = await app.inject({ method, url: `/api/v1/${path}`, headers: { authorization: `Bearer ${user.token}` }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(r.statusCode, expected, r.body); return r.json().data;
  }
  async function order(user: User) {
    const p = (await query("INSERT INTO billing_products(name,price_fen,credits,plan_code,duration_days,enabled) VALUES('All features',9900,0,'all_features',30,true) RETURNING id"))!.rows[0];
    return call(user, 'POST', 'billing/orders', { productId: p.id, idempotencyKey: randomUUID() });
  }
  async function payment(user: User) {
    const o = await order(user);
    const checkout = await call(user, 'POST', `billing/orders/${o.id}/pay`, {});
    // Remaining cases exercise recovery/refunds of already-created historical trades.
    await query("UPDATE billing_orders SET snapshot=jsonb_set(jsonb_set(jsonb_set(snapshot,'{credits}','100'),'{planCode}','null'),'{durationDays}','0') WHERE id=$1",[o.id]);
    return (await query('SELECT * FROM billing_payments WHERE id=$1', [checkout.paymentId]))!.rows[0];
  }
  function paid(p: Record<string, string>): Record<string, string> {
    return { out_trade_no: p.merchant_order_no, trade_no: `TRADE-${p.id}`, total_amount: '99.00', app_id: config.appId,
      seller_id: config.sellerId, trade_status: 'TRADE_SUCCESS', sign_type: 'RSA2', sign: 'valid', gmt_payment: `${previousBillDate()} 10:00:00` };
  }
  async function notify(payload: Record<string, string>, expected = 200) {
    const r = await app.inject({ method: 'POST', url: '/api/payments/alipay/notify',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://untrusted.invalid' }, payload: new URLSearchParams(payload).toString() });
    assert.equal(r.statusCode, expected, r.body); assert.equal(r.body, expected === 200 ? 'success' : 'failure');
  }
  async function grant(p: { order_id: string }) { return (await query('SELECT * FROM billing_grants WHERE source_key=$1', [`order:${p.order_id}`]))!.rows[0]; }
  try {
    const buyer = await fixture(), outsider = await fixture(), operator = await fixture(true);
    await t.test('order, checkout and callbacks are durable, tenant scoped and idempotent', async () => {
      const o = await order(buyer);
      const [a, b] = await Promise.all([call(buyer, 'POST', `billing/orders/${o.id}/pay`, {}), call(buyer, 'POST', `billing/orders/${o.id}/pay`, {})]);
      assert.equal(a.paymentId, b.paymentId); assert.equal(a.url, b.url);
      await call(outsider, 'GET', `billing/orders/${o.id}`, undefined, 404);
      await call(outsider, 'POST', `billing/orders/${o.id}/pay`, {}, 404);
      await call(buyer, 'GET', 'platform-billing/payments', undefined, 403);
      await call(operator, 'POST', `platform-billing/orders/${o.id}/review`, { decision: 'approved', amountFen: 9900, reference: randomUUID(), note: 'test' }, 409);
      const p = (await query('SELECT * FROM billing_payments WHERE id=$1', [a.paymentId]))!.rows[0];
      const before=(await query('SELECT subscription_until FROM billing_accounts WHERE organization_id=$1',[buyer.organizationId]))!.rows[0].subscription_until;
      await notify({ ...paid(p), sign: 'forged' }, 400);
      await notify({ ...paid(p), total_amount: '0.01' }, 400);
      await notify({ ...paid(p), app_id: '2026111700000099' }, 400);
      await notify({ ...paid(p), seller_id: '2088000000000099' }, 400);
      assert.equal(await grant(p), undefined);
      await Promise.all([notify(paid(p)), notify(paid(p)), notify(paid(p))]);
      assert.equal(await grant(p), undefined);
      const after=(await query('SELECT subscription_until FROM billing_accounts WHERE organization_id=$1',[buyer.organizationId]))!.rows[0].subscription_until;
      assert.equal(new Date(after).getTime()-new Date(before).getTime(),30*86400000);
      await call(operator,'POST',`platform-billing/payments/${p.id}/refund`,{reason:'Time subscription needs review'},409);
      await notify({ ...paid(p), trade_status: 'WAIT_BUYER_PAY' });
      await notify({ ...paid(p), trade_status: 'TRADE_CLOSED' });
      assert.equal((await call(buyer, 'GET', `billing/orders/${o.id}`)).paymentStatus, 'paid');
      await notify({ ...paid(p), trade_no: 'OTHER-TRADE' }, 400);
      const history = await call(buyer, 'GET', 'billing/orders?page=1&pageSize=1');
      assert.equal(history.items[0].id, o.id); assert.equal(history.total, 1);
      assert.equal((await call(outsider, 'GET', 'billing/orders')).total, 0);
    });
    await t.test('callback parser rejects duplicate and oversized fields, normal API remains authenticated', async () => {
      const r = await app.inject({ method: 'POST', url: '/api/payments/alipay/notify', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'out_trade_no=a&out_trade_no=b' });
      assert.equal(r.statusCode, 400); assert.equal(r.body, 'failure');
      const big = await app.inject({ method: 'POST', url: '/api/payments/alipay/notify', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'x='.padEnd(70000, 'x') });
      assert.equal(big.statusCode, 400);
      assert.equal((await app.inject('/api/v1/billing/orders')).statusCode, 401);
    });
    await t.test('query recovery delivers after lost notification; closed states never erase paid', async () => {
      const p = await payment(buyer);
      respond = async () => ({ code: '10000', ...paid(p), send_pay_date: `${previousBillDate()} 10:00:00` });
      await service.sync(p.id, true); await service.sync(p.id, true);
      assert.equal((await grant(p)).available, 100);
      const closed = await payment(buyer);
      respond = async () => ({ code: '10000', ...paid(closed), trade_status: 'TRADE_CLOSED' });
      await service.sync(closed.id, true);
      assert.equal((await call(buyer, 'GET', `billing/orders/${closed.order_id}`)).paymentStatus, 'closed');
      assert.equal(await grant(closed), undefined);
    });
    await t.test('paid acknowledgment survives fulfillment failure and recovers exactly once', async () => {
      const p = await payment(buyer);
      await query("UPDATE billing_orders SET snapshot=jsonb_set(snapshot,'{credits}','0') WHERE id=$1", [p.order_id]);
      await notify(paid(p));
      assert.equal((await call(buyer, 'GET', `billing/orders/${p.order_id}`)).fulfillment, 'error');
      assert.equal(await grant(p), undefined);
      await query("UPDATE billing_orders SET snapshot=jsonb_set(snapshot,'{credits}','100') WHERE id=$1", [p.order_id]);
      await service.sync(p.id, true); await service.sync(p.id, true);
      assert.equal((await grant(p)).available, 100);
      assert.ok((await query("SELECT 1 FROM billing_payment_errors WHERE payment_id=$1 AND stage='fulfill'", [p.id]))!.rowCount);
    });
    await t.test('expired never-created and open trades close safely; late paid notification still delivers', async () => {
      const p = await payment(buyer);
      await query("UPDATE billing_payments SET expires_at=now()-interval '10 minutes' WHERE id=$1", [p.id]);
      respond = async () => ({ code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST' });
      await service.sync(p.id, true);
      assert.equal((await call(buyer, 'GET', `billing/orders/${p.order_id}`)).paymentStatus, 'closed');
      await notify(paid(p));
      assert.equal((await grant(p)).available, 100);
    });
    await t.test('refund freezes credits before networking and uncertainty never releases credits', async () => {
      const user = await fixture(), p = await payment(user); await notify(paid(p));
      await call(user, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'test' }, 403);
      respond = async () => { throw new Error('private-key-should-never-appear'); };
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'Unused pack' });
      let g = await grant(p); assert.equal(g.available, 0); assert.equal(g.refund_held, 100); assert.equal(g.revoked, 0);
      await withTransaction(async c => {
        const spec = { type: 'storyboard' }, q = await createQuote(c, user, spec);
        const taskId = randomUUID();
        await c.query("INSERT INTO generation_tasks(id,workspace_id,task_type,idempotency_key,created_by) VALUES($1,$2,'storyboard',$4,$3)", [taskId, user.workspaceId, user.id, taskId]);
        await reserveTask(c, user, taskId, spec, q.id);
      });
      const r = (await query('SELECT * FROM billing_refunds WHERE payment_id=$1', [p.id]))!.rows[0];
      await query('UPDATE billing_refunds SET next_check_at=now() WHERE id=$1', [r.id]);
      respond = async (method, content) => method.endsWith('refund.query') ? { code: '40004', sub_code: 'ACQ.REFUND_NOT_EXIST' }
        : { code: '10000', out_trade_no: p.merchant_order_no, trade_no: `TRADE-${p.id}`, refund_fee: '99.00', gmt_refund_pay: `${previousBillDate()} 11:00:00` };
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refresh`, {});
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'Retry' });
      g = await grant(p); assert.equal(g.available, 0); assert.equal(g.refund_held, 0); assert.equal(g.revoked, 100);
      assert.equal(g.available + g.reserved + g.consumed + g.refund_held + g.revoked, g.total);
      assert.equal((await query("SELECT count(*)::int n FROM billing_ledger WHERE reference_key=$1", [`refund:${r.id}`]))!.rows[0].n, 1);
      const log = await call(operator, 'GET', 'platform-billing/payments');
      assert.ok(!JSON.stringify(log).includes('private-key-should-never-appear'));
      assert.ok(calls.some(c => c.content.out_request_no === r.request_no));
    });
    await t.test('confirmed refund query recovers without submitting another refund; self approval forbidden', async () => {
      const user = await fixture(true), p = await payment(user); await notify(paid(p));
      await call(user, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'Self' }, 403);
      respond = async () => ({ code: '10000', refund_status: 'REFUND_SUCCESS', out_trade_no: p.merchant_order_no,
        trade_no: `TRADE-${p.id}`, refund_amount: '99.00', gmt_refund_pay: `${previousBillDate()} 11:00:00` });
      const before = calls.filter(c => c.method === 'alipay.trade.refund').length;
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'Approved unused pack' });
      assert.equal(calls.filter(c => c.method === 'alipay.trade.refund').length, before);
      assert.equal((await grant(p)).revoked, 100);
    });
    await t.test('used and reserved packs cannot refund', async () => {
      const user = await fixture(), p = await payment(user); await notify(paid(p));
      await query('UPDATE billing_grants SET available=90,reserved=10 WHERE source_key=$1', [`order:${p.order_id}`]);
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'in use' }, 409);
      await query('UPDATE billing_grants SET reserved=0,consumed=10 WHERE source_key=$1', [`order:${p.order_id}`]);
      await call(operator, 'POST', `platform-billing/payments/${p.id}/refund`, { reason: 'used' }, 409);
    });
    await t.test('bill reconciliation spans key rotation versions and flags actual differences', async () => {
      const user = await fixture(), p = await payment(user); await notify(paid(p));
      await query("UPDATE billing_payments SET config_version='rotated-v2' WHERE id=$1", [p.id]);
      const csv = `\uFEFF支付宝交易号,商户订单号,业务类型,订单金额（元）,服务费（元）,退款批次号/请求号\nTRADE-${p.id},${p.merchant_order_no},交易,99.00,0.60,\nunknown,missing,交易,1.00,0.00,\n`;
      respond = async () => ({ code: '10000', bill_download_url: 'https://example.invalid/bill.zip' });
      const result = await reconcileAlipay('test-v1', previousBillDate(), service.gateway, async () => zipSync({ 'detail.csv': strToU8(csv) }));
      const job = (await query('SELECT * FROM billing_reconciliations WHERE id=$1', [result.id]))!.rows[0];
      assert.equal(job.status, 'completed'); assert.equal(job.summary.paymentFen, 10000);
      assert.equal(job.summary.feeFen, 60);
      assert.ok(job.differences.some((d: { orderNo: string }) => d.orderNo === 'missing'));
      assert.ok(!job.differences.some((d: { orderNo: string }) => d.orderNo === p.merchant_order_no));
      await assert.rejects(reconcileAlipay('test-v1', '2099-01-01', service.gateway));
      await assert.rejects(reconcileAlipay('test-v1', previousBillDate(), service.gateway, async () => new Uint8Array([1])));
      assert.equal((await query('SELECT status FROM billing_reconciliations WHERE id=$1', [result.id]))!.rows[0].status, 'error');
    });
    await t.test('append-only ledger survives and pagination persists across sessions', async () => {
      await assert.rejects(query('DELETE FROM billing_ledger WHERE organization_id=$1', [buyer.organizationId]));
      const token = (await createSession(buyer.id, buyer.workspaceId)).token;
      const page = await call({ ...buyer, token }, 'GET', 'billing/orders?page=2&pageSize=1');
      assert.equal(page.items.length, 1); assert.ok(page.pageInfo.hasPreviousPage);
    });
  } finally {
    await app.close(); await dispose();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
  }
});
