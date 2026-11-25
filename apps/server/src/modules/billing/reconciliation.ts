import { unzipSync } from 'fflate';
import { parse } from 'csv-parse/sync';
import { query } from '../../infrastructure/postgres.js';
import { HttpError } from '../../infrastructure/http.js';
import { alipayVersions, resolveAlipayGateway, yuanToFen, type GatewayResolver } from './alipay.js';
import { paymentFailure } from './payments.js';

export type BillRow = { orderNo: string; tradeNo: string; refundNo: string; kind: 'payment' | 'refund'; amountFen: number; feeFen: number };
const signedFen = (value: string) => value.startsWith('-') ? -yuanToFen(value.slice(1)) : yuanToFen(value.replace(/^\+/, ''));

export function parseAlipayBill(archive: Uint8Array): BillRow[] {
  let size = 0, count = 0;
  const files = unzipSync(archive, { filter(file) {
    size += file.originalSize; count++;
    if (size > 32 * 1024 * 1024 || count > 30) throw new HttpError(502, 'ALIPAY_BILL_TOO_LARGE');
    return file.name.endsWith('.csv') && !file.name.includes('汇总');
  } });
  const rows: BillRow[] = [];
  let found = false;
  for (const content of Object.values(files)) {
    const text = content[0] === 0xef && content[1] === 0xbb
      ? new TextDecoder('utf-8').decode(content) : new TextDecoder('gb18030').decode(content);
    const records = parse(text, { bom: true, comment: '#', skip_empty_lines: true, relax_column_count: true, trim: true }) as string[][];
    const headerIndex = records.findIndex(row => row.includes('商户订单号') && row.includes('支付宝交易号') && row.includes('业务类型'));
    if (headerIndex < 0) continue;
    const header = records[headerIndex];
    const amount = header.findIndex(x => /^订单金额[（(]元[）)]$/.test(x));
    const fee = header.findIndex(x => /^服务费[（(]元[）)]$/.test(x));
    if (amount < 0 || fee < 0) throw new HttpError(502, 'ALIPAY_BILL_FORMAT_UNSUPPORTED');
    found = true;
    for (const row of records.slice(headerIndex + 1)) {
      const get = (name: string) => row[header.indexOf(name)]?.trim() ?? '';
      const orderNo = get('商户订单号');
      if (!orderNo || orderNo.includes('合计')) continue;
      const kind = get('业务类型');
      if (!['交易', '退款'].includes(kind)) throw new HttpError(502, 'ALIPAY_BILL_BUSINESS_UNSUPPORTED');
      const refundNo = get('退款批次号/请求号') || get('商户业务号') || get('商户退款单号');
      if (kind === '退款' && !refundNo) throw new HttpError(502, 'ALIPAY_BILL_REFUND_ID_MISSING');
      rows.push({ orderNo, tradeNo: get('支付宝交易号'), refundNo, kind: kind === '退款' ? 'refund' : 'payment',
        amountFen: Math.abs(signedFen(row[amount])), feeFen: signedFen(row[fee]) });
    }
  }
  if (!found) throw new HttpError(502, 'ALIPAY_BILL_FORMAT_UNSUPPORTED');
  return rows;
}

async function downloadBill(address: string) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
    !['alipay.com', 'alipayobjects.com', 'alipaydev.com'].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
    throw new HttpError(502, 'ALIPAY_BILL_URL_INVALID');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok || !response.body) throw new HttpError(502, 'ALIPAY_BILL_DOWNLOAD_FAILED');
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 10 * 1024 * 1024) throw new HttpError(502, 'ALIPAY_BILL_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function previousBillDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 86400000));
}

export async function reconcileAlipay(version: string, date: string, gateway: GatewayResolver = resolveAlipayGateway,
  download: (url: string) => Promise<Uint8Array> = downloadBill) {
  const day = new Date(`${date}T00:00:00+08:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.getTime()) || date > previousBillDate()
    || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(day) !== date) throw new HttpError(400, 'BILL_DATE_INVALID');
  const g = await gateway(version);
  const job = (await query(`INSERT INTO billing_reconciliations(config_version,bill_date,status) VALUES($1,$2,'running')
    ON CONFLICT(config_version,bill_date) DO UPDATE SET status='running',updated_at=now(),last_error=NULL
    WHERE billing_reconciliations.status<>'running' OR billing_reconciliations.updated_at<now()-interval '5 minutes' RETURNING id`, [version, date]))?.rows[0];
  if (!job) throw new HttpError(409, 'RECONCILIATION_RUNNING');
  try {
    const response = await g.execute('alipay.data.dataservice.bill.downloadurl.query', { bill_type: 'trade', bill_date: date });
    if (response.code !== '10000' || !response.bill_download_url) throw new HttpError(502, 'ALIPAY_BILL_NOT_AVAILABLE');
    const rows = parseAlipayBill(await download(response.bill_download_url));
    const differences: Record<string, unknown>[] = [];
    const payments = (await query(`SELECT p.*,o.organization_id FROM billing_payments p JOIN billing_orders o ON o.id=p.order_id
      WHERE p.environment=$1 AND p.app_id=$2 AND p.seller_id=$3`, [g.config.environment, g.config.appId, g.config.sellerId]))?.rows ?? [];
    const refunds = (await query(`SELECT r.*,p.merchant_order_no FROM billing_refunds r JOIN billing_payments p ON p.id=r.payment_id
      WHERE p.environment=$1 AND p.app_id=$2 AND p.seller_id=$3`, [g.config.environment, g.config.appId, g.config.sellerId]))?.rows ?? [];
    const byOrder = new Map(payments.map(p => [p.merchant_order_no, p]));
    const byRefund = new Map(refunds.map(r => [r.request_no, r]));
    let paymentFen = 0, refundFen = 0, feeFen = 0;
    const seen = new Set<string>(), seenRefund = new Set<string>();
    for (const row of rows) {
      feeFen += row.feeFen;
      const local = byOrder.get(row.orderNo);
      if (row.kind === 'payment') {
        paymentFen += row.amountFen; seen.add(row.orderNo);
        if (!local || local.amount_fen !== row.amountFen || local.trade_no !== row.tradeNo || local.status !== 'paid' || local.fulfillment !== 'delivered') {
          differences.push({ type: 'payment_mismatch', orderNo: row.orderNo, paymentId: local?.id, amountFen: row.amountFen });
        }
      } else {
        refundFen += row.amountFen; seenRefund.add(row.refundNo);
        const refund = byRefund.get(row.refundNo);
        if (!refund || refund.merchant_order_no !== row.orderNo || refund.amount_fen !== row.amountFen || refund.status !== 'succeeded') {
          differences.push({ type: 'refund_mismatch', orderNo: row.orderNo, refundNo: row.refundNo, amountFen: row.amountFen });
        }
      }
    }
    for (const p of payments) {
      if (p.status === 'paid' && !p.provider_paid_at && !seen.has(p.merchant_order_no)) {
        differences.push({ type: 'payment_time_unknown', paymentId: p.id, orderNo: p.merchant_order_no });
      } else if (p.status === 'paid' && p.provider_paid_at && new Date(p.provider_paid_at).getTime() >= day.getTime()
        && new Date(p.provider_paid_at).getTime() < day.getTime() + 86400000 && !seen.has(p.merchant_order_no)) {
        differences.push({ type: 'missing_upstream_payment', paymentId: p.id, orderNo: p.merchant_order_no });
      }
    }
    for (const r of refunds) {
      if (r.status === 'succeeded' && !r.provider_refunded_at && !seenRefund.has(r.request_no)) {
        differences.push({ type: 'refund_time_unknown', refundNo: r.request_no });
      } else if (r.status === 'succeeded' && new Date(r.provider_refunded_at).getTime() >= day.getTime()
        && new Date(r.provider_refunded_at).getTime() < day.getTime() + 86400000 && !seenRefund.has(r.request_no)) {
        differences.push({ type: 'missing_upstream_refund', refundNo: r.request_no });
      }
    }
    await query(`UPDATE billing_reconciliations SET status='completed',summary=$2::jsonb,differences=$3::jsonb,updated_at=now() WHERE id=$1`,
      [job.id, JSON.stringify({ rows: rows.length, paymentFen, refundFen, feeFen }), JSON.stringify(differences)]);
    return { id: job.id, differences: differences.length };
  } catch (error) {
    await query("UPDATE billing_reconciliations SET status='error',last_error=$2,updated_at=now() WHERE id=$1", [job.id, error instanceof HttpError ? error.code : 'RECONCILIATION_FAILED']);
    await paymentFailure('reconciliation', error);
    throw error;
  }
}

export async function recoverReconciliations() {
  const configs = await alipayVersions();
  // The previous three days cover delayed bill publication and short outages; older dates can be replayed by an operator.
  for (const config of configs) for (let offset = 0; offset < 3; offset++) {
    const date = new Date(`${previousBillDate()}T12:00:00Z`); date.setUTCDate(date.getUTCDate() - offset);
    const day = date.toISOString().slice(0, 10);
    const existing = (await query(`SELECT 1 FROM billing_reconciliations WHERE config_version=$1 AND bill_date=$2
      AND (status='completed' OR updated_at>now()-interval '1 hour')`, [config.version, day]))?.rowCount;
    if (!existing) { try { await reconcileAlipay(config.version, day); } catch { /* Recorded; next sweep retries. */ } }
  }
}
