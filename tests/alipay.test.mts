import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { alipayTimestamp, fenToYuan, loadAlipayConfigs, resolveAlipayGateway, yuanToFen } from '../apps/server/src/modules/billing/alipay.js';
import { parseAlipayBill } from '../apps/server/src/modules/billing/reconciliation.js';

test('exact integer payment amounts and provider timestamps', () => {
  for (const [fen, yuan] of [[1, '0.01'], [29, '0.29'], [9990, '99.90'], [100000000, '1000000.00']] as const) {
    assert.equal(fenToYuan(fen), yuan); assert.equal(yuanToFen(yuan), fen);
  }
  for (const value of ['-1', '1e2', '0.001', 'NaN', '1000000.01', ' 1', '']) assert.throws(() => yuanToFen(value));
  for (const value of [0, -1, 0.1, NaN, 100000001]) assert.throws(() => fenToYuan(value));
  assert.equal(alipayTimestamp('2026-11-16 12:00:00')?.toISOString(), '2026-11-16T04:00:00.000Z');
  assert.equal(alipayTimestamp('bad'), null);
});

test('official SDK signs checkout and verifies once-decoded RSA2 callback; environment isolated', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'alipay-sdk-test-'));
  const previous = { file: process.env.ALIPAY_CONFIG_FILE, enabled: process.env.ALIPAY_ENABLED, environment: process.env.ALIPAY_ENVIRONMENT, node: process.env.NODE_ENV, db: process.env.DATABASE_URL };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const config = { version: 'test-v1', environment: 'production', appId: '2026111700000001', sellerId: '2088000000000001',
    privateKeyPath: 'private.pem', alipayPublicKeyPath: 'public.pem', keyType: 'PKCS8',
    notifyUrl: 'https://example.invalid/api/payments/alipay/notify', returnUrl: 'https://example.invalid/billing' };
  const file = join(directory, 'config.json');
  try {
    await writeFile(join(directory, 'private.pem'), privateKey); await writeFile(join(directory, 'public.pem'), publicKey);
    await writeFile(file, JSON.stringify({ activeVersion: config.version, configs: [config] }));
    process.env.ALIPAY_CONFIG_FILE = file; process.env.ALIPAY_ENVIRONMENT = 'production'; process.env.ALIPAY_ENABLED = 'true';
    delete process.env.DATABASE_URL;
    const g = await resolveAlipayGateway();
    const url = new URL(g.checkout('LD-test', 29, 'Test credits', new Date('2026-11-17T01:00:00Z')));
    assert.equal(url.hostname, 'openapi.alipay.com'); assert.equal(url.searchParams.get('method'), 'alipay.trade.page.pay');
    const content = JSON.parse(url.searchParams.get('biz_content')!);
    assert.equal(content.total_amount, '0.29'); assert.equal(content.time_expire, '2026-11-17 09:00:00');
    assert.ok(url.searchParams.get('sign')); assert.ok(url.searchParams.get('return_url')!.includes('payment_return=1'));
    const parameters: Record<string, string> = { out_trade_no: 'LD-test', total_amount: '0.29', subject: '100% + value', sign_type: 'RSA2' };
    const canonical = Object.entries(parameters).filter(([key]) => key !== 'sign_type').sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
    parameters.sign = sign('RSA-SHA256', Buffer.from(canonical), privateKey).toString('base64');
    assert.equal(g.verify(Object.fromEntries(new URLSearchParams(new URLSearchParams(parameters).toString()))), true);
    assert.equal(g.verify({ ...parameters, total_amount: '0.30' }), false);
    process.env.ALIPAY_ENABLED = 'false'; await assert.rejects(() => Promise.resolve(resolveAlipayGateway()));
    assert.equal((await resolveAlipayGateway(config.version)).config.version, config.version);
    process.env.ALIPAY_ENVIRONMENT = 'sandbox'; assert.throws(() => loadAlipayConfigs());
    await writeFile(file, JSON.stringify({ activeVersion: config.version, configs: [{ ...config, environment: 'sandbox' }] }));
    process.env.NODE_ENV = 'production'; process.env.DATABASE_URL = 'postgres://localhost/billing_sandbox'; assert.throws(() => loadAlipayConfigs());
    process.env.NODE_ENV = 'development'; assert.equal(loadAlipayConfigs().configs[0].environment, 'sandbox');
    process.env.DATABASE_URL = 'postgres://localhost/business'; assert.throws(() => loadAlipayConfigs());
  } finally {
    for (const [name, value] of Object.entries({ ALIPAY_CONFIG_FILE: previous.file, ALIPAY_ENABLED: previous.enabled, ALIPAY_ENVIRONMENT: previous.environment, NODE_ENV: previous.node, DATABASE_URL: previous.db })) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test('bill parser handles signed amounts and rejects unknown or oversized archives', () => {
  const csv = '\uFEFF# header\n支付宝交易号,商户订单号,业务类型,订单金额(元),服务费(元),退款批次号/请求号\nt1,o1,交易,99.00,0.60,\nt1,o1,退款,-99.00,-0.60,r1\n';
  const rows = parseAlipayBill(zipSync({ 'detail.csv': strToU8(csv), '汇总.csv': strToU8('ignored') }));
  assert.deepEqual(rows, [{ orderNo: 'o1', tradeNo: 't1', refundNo: '', kind: 'payment', amountFen: 9900, feeFen: 60 },
    { orderNo: 'o1', tradeNo: 't1', refundNo: 'r1', kind: 'refund', amountFen: 9900, feeFen: -60 }]);
  assert.deepEqual(parseAlipayBill(zipSync({ 'detail.csv': strToU8(csv.replace('退款批次号/请求号', '商户业务号')) })), rows);
  assert.throws(() => parseAlipayBill(zipSync({ 'detail.csv': strToU8(csv.replace(',r1', ',')) })));
  assert.throws(() => parseAlipayBill(zipSync({ 'detail.csv': strToU8(csv.replace('退款,-99', 'unknown,-99')) })));
  assert.throws(() => parseAlipayBill(zipSync({ 'detail.csv': new Uint8Array(33 * 1024 * 1024) })));
  assert.throws(() => parseAlipayBill(zipSync({ 'detail.csv': strToU8('unknown headers') })));
});
