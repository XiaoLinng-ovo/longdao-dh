import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit, HttpError } from '../../infrastructure/http.js';
import { recordTaskFailure } from '../../infrastructure/task-failure-logs.js';
import { accountForWorkspace, deliverOrder, isSubscriptionProduct, requireAccountEnabled, requireOwner, type BillingUser } from './service.js';
import { alipayTimestamp, fenToYuan, resolveAlipayGateway, yuanToFen, type AlipayGateway, type AlipayResult, type GatewayResolver } from './alipay.js';

export type Payment = {
  id: string; order_id: string; merchant_order_no: string; config_version: string;
  environment: string; app_id: string; seller_id: string; amount_fen: number; trade_no: string | null;
  status: string; fulfillment: string; expires_at: Date; paid_at: Date | null;
};
type Order = { id: string; organization_id: string; workspace_id: string; created_by: string; status: string;
  payment_channel: string; snapshot: { name: string; priceFen: number; credits: number; planCode: string | null; durationDays: number } };

async function orderLock(client: PoolClient, id: string) {
  const order = (await client.query<Order>('SELECT * FROM billing_orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!order) throw new HttpError(404, 'BILLING_ORDER_NOT_FOUND');
  return order;
}
export async function authorizeOrder(user: BillingUser, id: string, owner = false) {
  return withTransaction(async client => {
    const account = await accountForWorkspace(client, user.workspaceId);
    if (!account) throw new HttpError(404, 'BILLING_ORDER_NOT_FOUND');
    const order = (await client.query<Order>('SELECT * FROM billing_orders WHERE id=$1 AND organization_id=$2', [id, account.organizationId])).rows[0];
    if (!order) throw new HttpError(404, 'BILLING_ORDER_NOT_FOUND');
    const manager=await client.query(`SELECT 1 FROM memberships m WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.status='active'
      AND (m.role='tenant_admin' OR (m.role='platform_admin' AND EXISTS(SELECT 1 FROM platform_administrators a WHERE a.user_id=m.user_id)))`,[user.id,user.workspaceId]);
    if(!manager.rowCount) throw new HttpError(404,'BILLING_ORDER_NOT_FOUND');
    if (owner) { requireAccountEnabled(account); requireOwner(account, user.id); }
    return order;
  });
}
export async function paymentFailure(stage: string, error: unknown, paymentId?: string) {
  const code = error instanceof HttpError ? error.code : 'PAYMENT_INTERNAL_ERROR';
  try {
    await query('INSERT INTO billing_payment_errors(payment_id,stage,error_code) VALUES($1,$2,$3)', [paymentId ?? null, stage, code]);
  } catch { /* The shared failure logger also supports local file fallback. */ }
  await recordTaskFailure({ source: 'payment', taskId: paymentId ?? stage,
    error: { code, message: code }, details: { stage, paymentId } });
}

export class PaymentService {
  constructor(readonly gateway: GatewayResolver = resolveAlipayGateway) {}

  async begin(user: BillingUser, orderId: string) {
    await authorizeOrder(user, orderId, true);
    const payment = await withTransaction(async client => {
      const order = await orderLock(client, orderId);
      const existing = (await client.query<Payment>('SELECT * FROM billing_payments WHERE order_id=$1', [orderId])).rows[0];
      if(!isSubscriptionProduct(order.snapshot))throw new HttpError(409,'LEGACY_PRODUCT_RETIRED','旧算力商品已停止销售，请重新购买订阅；已付款订单由平台核对');
      if (existing) return existing;
      if (order.status !== 'pending') throw new HttpError(409, 'BILLING_ORDER_FINAL', '订单已处理，不能再次付款');
      const { config } = await this.gateway();
      const row = (await client.query<Payment>(`INSERT INTO billing_payments(order_id,merchant_order_no,config_version,environment,app_id,seller_id,amount_fen)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [orderId, `LD${randomUUID().replaceAll('-', '')}`,
        config.version, config.environment, config.appId, config.sellerId, order.snapshot.priceFen])).rows[0];
      await client.query("UPDATE billing_orders SET payment_channel='alipay' WHERE id=$1", [orderId]);
      return row;
    });
    if (payment.status !== 'pending') throw new HttpError(409, 'PAYMENT_NOT_PAYABLE', '订单已支付或关闭，请刷新订单');
    if (new Date(payment.expires_at).getTime() <= Date.now()) {
      await this.sync(payment.id, true);
      throw new HttpError(409, 'PAYMENT_EXPIRED', '支付已到期，请刷新订单确认结果后重新购买');
    }
    // Disabling new checkout does not disable callbacks or recovery of existing trades.
    await this.gateway();
    const gateway = await this.forPayment(payment);
    const order = await authorizeOrder(user, orderId);
    return { paymentId: payment.id, environment: payment.environment, expiresAt: payment.expires_at,
      url: gateway.checkout(payment.merchant_order_no, payment.amount_fen, order.snapshot.name, new Date(payment.expires_at)) };
  }

  private async forPayment(payment: Payment): Promise<AlipayGateway> {
    const gateway = await this.gateway(payment.config_version);
    if (gateway.config.appId !== payment.app_id || gateway.config.sellerId !== payment.seller_id || gateway.config.environment !== payment.environment) {
      throw new HttpError(409, 'PAYMENT_CONFIG_CHANGED', '历史支付配置发生变更，请恢复原配置版本');
    }
    return gateway;
  }

  async notify(parameters: Record<string, string>) {
    const payment = (await query<Payment>('SELECT * FROM billing_payments WHERE merchant_order_no=$1', [parameters.out_trade_no]))?.rows[0];
    if (!payment) throw new HttpError(400, 'PAYMENT_UNKNOWN');
    const gateway = await this.forPayment(payment);
    if (parameters.sign_type !== 'RSA2' || !gateway.verify(parameters)) throw new HttpError(400, 'PAYMENT_SIGNATURE_INVALID');
    if (parameters.app_id !== payment.app_id || parameters.seller_id !== payment.seller_id) throw new HttpError(400, 'PAYMENT_IDENTITY_MISMATCH');
    await this.apply(payment, parameters, 'notify', createHash('sha256').update(JSON.stringify(Object.entries(parameters).sort())).digest('hex'));
    await this.fulfill(payment.id);
  }

  private async apply(payment: Payment, result: AlipayResult, source: 'notify' | 'query', eventKey: string) {
    if (result.out_trade_no !== payment.merchant_order_no || !result.trade_no || result.trade_no.length > 128
      || yuanToFen(result.total_amount) !== payment.amount_fen || result.seller_id && result.seller_id !== payment.seller_id) {
      throw new HttpError(400, 'PAYMENT_DETAILS_MISMATCH');
    }
    const status = result.trade_status;
    if (!['WAIT_BUYER_PAY', 'TRADE_SUCCESS', 'TRADE_FINISHED', 'TRADE_CLOSED'].includes(status ?? '')) throw new HttpError(400, 'PAYMENT_STATUS_INVALID');
    await withTransaction(async client => {
      await orderLock(client, payment.order_id);
      const current = (await client.query<Payment>('SELECT * FROM billing_payments WHERE id=$1 FOR UPDATE', [payment.id])).rows[0];
      if (current.trade_no && current.trade_no !== result.trade_no) throw new HttpError(409, 'PAYMENT_TRADE_CONFLICT');
      await client.query(`INSERT INTO billing_payment_events(payment_id,event_key,source,trade_status) VALUES($1,$2,$3,$4)
        ON CONFLICT(event_key) DO NOTHING`, [payment.id, `${payment.id}:${eventKey}`, source, status]);
      const paid = status === 'TRADE_SUCCESS' || status === 'TRADE_FINISHED';
      // A full refund also produces TRADE_CLOSED. It must never undo the paid record.
      await client.query(`UPDATE billing_payments SET trade_no=$2,status=CASE WHEN $3 THEN 'paid' WHEN status='paid' THEN status
        WHEN $4='TRADE_CLOSED' THEN 'closed' ELSE status END,paid_at=CASE WHEN $3 THEN COALESCE(paid_at,now()) ELSE paid_at END,
        provider_paid_at=CASE WHEN $3 THEN COALESCE(provider_paid_at,$5) ELSE provider_paid_at END,
        last_error=NULL,updated_at=now() WHERE id=$1`, [payment.id, result.trade_no, paid, status,
        alipayTimestamp(result.gmt_payment ?? result.send_pay_date)]);
    });
  }

  async fulfill(paymentId: string) {
    const payment = (await query<Payment>('SELECT * FROM billing_payments WHERE id=$1', [paymentId]))?.rows[0];
    if (!payment || payment.status !== 'paid' || payment.fulfillment === 'delivered') return;
    try {
      await withTransaction(async client => {
        const order = await orderLock(client, payment.order_id);
        const current = (await client.query<Payment>('SELECT * FROM billing_payments WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
        if (current.fulfillment === 'delivered' || current.status !== 'paid') return;
        if (order.status !== 'pending') throw new HttpError(409, 'PAYMENT_ORDER_CONFLICT');
        await deliverOrder(client,order,null,`支付宝自动到账：${order.snapshot.name}`);
        await client.query(`UPDATE billing_orders SET status='approved',payment_reference=$2,review_note='支付宝核验自动到账' WHERE id=$1`,
          [order.id, `alipay:${current.environment}:${current.trade_no}`]);
        await client.query("UPDATE billing_payments SET fulfillment='delivered',last_error=NULL,updated_at=now() WHERE id=$1", [paymentId]);
        await client.query(`INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result)
          VALUES($1,NULL,'billing.payment.fulfilled','billing_order',$2,$3,'success')`, [order.workspace_id, order.id, `payment:${paymentId}`]);
      });
    } catch (error) {
      await query("UPDATE billing_payments SET fulfillment='error',last_error='PAYMENT_FULFILLMENT_FAILED',next_check_at=now()+interval '1 minute' WHERE id=$1 AND fulfillment<>'delivered'", [paymentId]);
      await paymentFailure('fulfill', error, paymentId);
    }
  }

  async sync(paymentId: string, force = false) {
    const payment = (await query<Payment>(`UPDATE billing_payments SET next_check_at=now()+interval '1 minute',attempts=attempts+1
      WHERE id=$1 AND ($2 OR next_check_at<=now()) RETURNING *`, [paymentId, force]))?.rows[0];
    if (!payment) return;
    try {
      if (payment.status === 'paid') { await this.fulfill(payment.id); return; }
      if (payment.status === 'closed') return;
      const gateway = await this.forPayment(payment);
      const result = await gateway.execute('alipay.trade.query', { out_trade_no: payment.merchant_order_no });
      const expired = new Date(payment.expires_at).getTime() <= Date.now();
      if (result.code === '10000') {
        await this.apply(payment, result, 'query', `query:${randomUUID()}`);
        if (['TRADE_SUCCESS', 'TRADE_FINISHED'].includes(result.trade_status ?? '')) { await this.fulfill(payment.id); return; }
      } else if (result.sub_code !== 'ACQ.TRADE_NOT_EXIST') throw new HttpError(502, 'ALIPAY_QUERY_FAILED');
      if (expired && (result.sub_code === 'ACQ.TRADE_NOT_EXIST' || result.trade_status === 'WAIT_BUYER_PAY')) {
        // Even a non-existent trade must be closed upstream: an old signed cashier URL may still be open.
        const closed = await gateway.execute('alipay.trade.close', { out_trade_no: payment.merchant_order_no });
        const neverCreated = result.sub_code === 'ACQ.TRADE_NOT_EXIST' && closed.sub_code === 'ACQ.TRADE_NOT_EXIST'
          && Date.now() > new Date(payment.expires_at).getTime() + 5 * 60000;
        if (closed.code === '10000' || neverCreated) {
          if (!neverCreated && closed.out_trade_no !== payment.merchant_order_no) throw new HttpError(502, 'PAYMENT_DETAILS_MISMATCH');
          await withTransaction(async client => {
            await orderLock(client, payment.order_id);
            await client.query(`INSERT INTO billing_payment_events(payment_id,event_key,source,trade_status)
              VALUES($1,$2,'close','TRADE_CLOSED') ON CONFLICT DO NOTHING`, [payment.id, `${payment.id}:expired-close`]);
            await client.query("UPDATE billing_payments SET status='closed',last_error=NULL,updated_at=now() WHERE id=$1 AND status='pending'", [payment.id]);
          });
        } else if (closed.sub_code !== 'ACQ.TRADE_NOT_EXIST') throw new HttpError(502, 'ALIPAY_CLOSE_UNCERTAIN');
      }
    } catch (error) {
      await query("UPDATE billing_payments SET last_error=$2,updated_at=now() WHERE id=$1", [paymentId, error instanceof HttpError ? error.code : 'PAYMENT_SYNC_FAILED']);
      await paymentFailure('query', error, paymentId);
      throw error;
    }
  }

  async requestRefund(paymentId: string, actor: { id: string }, reason: string, requestId: string) {
    const payment = (await query<Payment>('SELECT * FROM billing_payments WHERE id=$1', [paymentId]))?.rows[0];
    if (!payment) throw new HttpError(404, 'PAYMENT_NOT_FOUND');
    const refund = await withTransaction(async client => {
      const order = await orderLock(client, payment.order_id);
      if (order.created_by === actor.id) throw new HttpError(403, 'REFUND_SELF_APPROVAL_FORBIDDEN', '不能审批自己的退款');
      const existing = (await client.query('SELECT * FROM billing_refunds WHERE payment_id=$1', [paymentId])).rows[0];
      if (existing) return existing;
      const current = (await client.query<Payment>('SELECT * FROM billing_payments WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
      if (current.status !== 'paid' || current.fulfillment !== 'delivered' || order.snapshot.planCode) throw new HttpError(409, 'REFUND_MANUAL_REVIEW_REQUIRED', '仅支持已到账、未使用的纯算力包全额退款');
      await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 FOR UPDATE', [order.organization_id]);
      const grant = (await client.query("SELECT * FROM billing_grants WHERE organization_id=$1 AND source_key=$2 FOR UPDATE", [order.organization_id, `order:${order.id}`])).rows[0];
      if (!grant || grant.kind !== 'paid' || grant.available !== grant.total || grant.reserved || grant.consumed || grant.refund_held || grant.revoked) {
        throw new HttpError(409, 'REFUND_CREDITS_IN_USE', '算力已使用或被任务预占，不能整包退款');
      }
      const row = (await client.query(`INSERT INTO billing_refunds(payment_id,request_no,amount_fen,credits,reason,approved_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [paymentId, `LR${randomUUID().replaceAll('-', '')}`, payment.amount_fen, grant.total, reason, actor.id])).rows[0];
      await client.query('UPDATE billing_grants SET available=0,refund_held=total WHERE id=$1', [grant.id]);
      await client.query(`INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,entry_type,available_delta,refund_held_delta,reference_key,note)
        VALUES($1,$2,$3,'refund_hold',$4,$5,$6,$7)`, [order.organization_id, order.workspace_id, actor.id, -grant.total, grant.total, `refund-hold:${row.id}`, reason]);
      await audit(client, order.workspace_id, actor.id, 'billing.refund.approve', 'billing_order', order.id, requestId);
      return row;
    });
    await this.syncRefund(refund.id);
    return { id: refund.id };
  }

  async syncRefund(refundId: string) {
    const refund = (await query(`UPDATE billing_refunds SET next_check_at=now()+interval '2 minutes'
      WHERE id=$1 AND status='pending' AND next_check_at<=now() RETURNING *`, [refundId]))?.rows[0];
    if (!refund) return;
    const payment = (await query<Payment>('SELECT * FROM billing_payments WHERE id=$1', [refund.payment_id]))!.rows[0];
    try {
      const gateway = await this.forPayment(payment);
      const queryResult = await gateway.execute('alipay.trade.fastpay.refund.query', {
        out_trade_no: payment.merchant_order_no, out_request_no: refund.request_no,
      });
      let confirmed = queryResult.code === '10000' && queryResult.refund_status === 'REFUND_SUCCESS';
      let result = queryResult;
      if (!confirmed) {
        if (queryResult.code !== '10000' && !['ACQ.TRADE_NOT_EXIST', 'ACQ.REFUND_NOT_EXIST'].includes(queryResult.sub_code ?? '')) throw new HttpError(502, 'ALIPAY_REFUND_QUERY_UNCERTAIN');
        result = await gateway.execute('alipay.trade.refund', { out_trade_no: payment.merchant_order_no, out_request_no: refund.request_no,
          refund_amount: fenToYuan(refund.amount_fen), refund_reason: refund.reason });
        confirmed = result.code === '10000';
      }
      if (!confirmed) throw new HttpError(502, 'ALIPAY_REFUND_UNCERTAIN', '退款尚未确认，算力保持冻结，请稍后查询');
      if (result.out_trade_no !== payment.merchant_order_no || result.trade_no !== payment.trade_no
        || yuanToFen(result.refund_amount ?? result.refund_fee) !== refund.amount_fen) throw new HttpError(502, 'REFUND_DETAILS_MISMATCH');
      await withTransaction(async client => {
        const order = await orderLock(client, payment.order_id);
        const current = (await client.query('SELECT * FROM billing_refunds WHERE id=$1 FOR UPDATE', [refund.id])).rows[0];
        if (current.status !== 'pending') return;
        await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 FOR UPDATE', [order.organization_id]);
        const grant = (await client.query('UPDATE billing_grants SET refund_held=refund_held-$3,revoked=revoked+$3 WHERE organization_id=$1 AND source_key=$2 AND refund_held=$3 RETURNING id',
          [order.organization_id, `order:${order.id}`, refund.credits])).rows[0];
        if (!grant) throw new HttpError(409, 'REFUND_LEDGER_CONFLICT');
        await client.query(`INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,entry_type,refund_held_delta,revoked_delta,reference_key,note)
          VALUES($1,$2,NULL,'refund',$3,$4,$5,'支付宝退款已确认')`, [order.organization_id, order.workspace_id, -refund.credits, refund.credits, `refund:${refund.id}`]);
        await client.query("UPDATE billing_refunds SET status='succeeded',last_error=NULL,provider_refunded_at=$2,updated_at=now() WHERE id=$1",
          [refund.id, alipayTimestamp(result.gmt_refund_pay)]);
      });
    } catch (error) {
      await query('UPDATE billing_refunds SET last_error=$2,updated_at=now() WHERE id=$1', [refund.id, error instanceof HttpError ? error.code : 'REFUND_INTERNAL_ERROR']);
      await paymentFailure('refund', error, payment.id);
      // An uncertain refund stays frozen. Never infer failure from a transport timeout.
    }
  }

  async recover() {
    const payments = (await query<{ id: string }>(`SELECT id FROM billing_payments WHERE next_check_at<=now()
      AND (status='pending' OR status='paid' AND fulfillment<>'delivered') ORDER BY next_check_at LIMIT 20`))?.rows ?? [];
    for (const payment of payments) { try { await this.sync(payment.id); } catch { /* Already persisted and retried later. */ } }
    const refunds = (await query<{ id: string }>("SELECT id FROM billing_refunds WHERE status='pending' AND next_check_at<=now() LIMIT 20"))?.rows ?? [];
    for (const refund of refunds) await this.syncRefund(refund.id);
  }
}
