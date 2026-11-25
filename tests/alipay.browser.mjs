import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// All API traffic is intercepted; this verifies UI without touching customer balances.
const origin = process.env.PAYMENT_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/alipay/', import.meta.url);
await mkdir(output, { recursive: true });
const order = { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', organizationId: 'qa-org',
  snapshot: { id: 'qa-product', name: '算力包', priceFen: 9900, credits: 1000, planCode: null, durationDays: 0 },
  status: 'approved', createdAt: '2026-11-16T01:00:00Z', paymentChannel: 'alipay', paymentId: 'qa-payment',
  merchantOrderNo: 'LD-qa-merchant-order', tradeNo: 'qa-alipay-trade', paymentStatus: 'paid', fulfillment: 'delivered',
  environment: 'production', expiresAt: '2026-11-16T02:00:00Z', paidAt: '2026-11-16T01:10:00Z',
  paymentError: null, refundStatus: null };
const orders = { items: [order, { ...order, id: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', paymentStatus: 'pending', status: 'pending', tradeNo: null, paidAt: null }],
  total: 2, pageInfo: { page: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false } };
const summary = { account: { organizationId: 'qa-org', ownerUserId: 'qa-user', planName: '算力账户', planCode: 'trial',
  status: 'active', concurrencyLimit: 2 }, canPurchase: true, isPlatformOperator: true, freeGeneration: false,
  paymentOptions: { enabled: true, environment: 'production' }, products: [order.snapshot], rates: [], ledger: [], orders: [], reservations: [],
  balances: [{ kind: 'paid', available: 1000, reserved: 0, consumed: 0, refundHeld: 0, revoked: 0 }] };
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport }); const page = await context.newPage(); const errors = [];
    const configWrites = [];
    const version = 'secure-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const configStatus = { activeVersion: null, enabled: false, managed: false, revision: 0, vaultReady: true,
      environment: 'production', availability: { enabled: false, environment: null }, versions: [] };
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      let data;
      if (path === '/api/health') data = { status: 'ok', service: 'qa', database: 'connected' };
      else if (path === '/api/auth/me') data = { id: 'qa-user', email: 'qa@example.invalid', displayName: '测试运营', workspaceId: 'qa-workspace', role: 'platform_admin' };
      else if (path === '/api/v1/billing') data = summary;
      else if (path === '/api/v1/billing/orders') data = orders;
      else if (path.startsWith('/api/v1/platform-billing/alipay-config')) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON(); configWrites.push({ path, body });
          if (path.endsWith('/versions')) {
            configStatus.versions = [{ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', version, createdAt: '2026-11-17T00:00:00Z' }];
            data = { version };
          } else {
            Object.assign(configStatus, { activeVersion: body.activeVersion, enabled: body.enabled, managed: true, revision: 1,
              availability: { enabled: body.enabled, environment: body.enabled ? 'production' : null } });
            data = { updated: true };
          }
        } else data = configStatus;
      }
      else if (path === '/api/v1/platform-billing') data = { customers: [], products: [], orders: [], rates: [], plans: [], pending: [] };
      else if (path === '/api/v1/platform-billing/payments') data = { ...orders, options: { enabled: false, environment: null }, versions: [], errors: [], reconciliations: [] };
      else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY', refreshIntervalMinutes: 30 }, dataSources: { productSelectionSource: 'doubao_search', thirdPartyEnabled: false } };
      else if (path.includes('workspaces')) data = [{ id: 'qa-workspace', name: '测试工作区' }];
      else data = { items: [], total: 0 };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }),
        headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } });
    });
    await page.goto(`${origin}/billing?payment_return=1`);
    await page.getByRole('button', { name: order.id, exact: true }).waitFor();
    await page.getByRole('button', { name: order.id, exact: true }).click();
    await page.getByText('qa-alipay-trade', { exact: true }).waitFor();
    assert.equal(await page.getByRole('tab', { name: '购买订单', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'page overflows viewport');
    await page.screenshot({ path: fileURLToPath(new URL(`orders-${viewport.width}.png`, output)), fullPage: true });
    await page.reload(); await page.getByRole('tab', { name: '购买订单', exact: true }).click();
    await page.getByRole('button', { name: order.id, exact: true }).waitFor();
    await page.goto(`${origin}/platform-billing`);
    await page.getByRole('tab', { name: '支付宝与退款', exact: true }).click();
    await page.getByText('支付宝：在线收款未开放', { exact: true }).waitFor();
    await page.getByRole('button', { name: /全额退款/ }).click();
    assert.equal(await page.getByRole('button', { name: '确认退款并冻结算力', exact: true }).isDisabled(), true);
    await page.getByLabel('审批依据').fill('测试确认，不提交退款');
    assert.equal(await page.getByRole('button', { name: '确认退款并冻结算力', exact: true }).isEnabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'admin page overflows viewport');
    await page.screenshot({ path: fileURLToPath(new URL(`operations-${viewport.width}.png`, output)), fullPage: true });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('tab', { name: '支付宝接口配置', exact: true }).click();
    await page.getByText('新增配置版本', { exact: true }).waitFor();
    const fields = { '应用 APPID': '2026111700000001', '商户 PID': '2088000000000001',
      '异步通知地址': 'https://merchant.invalid/api/payments/alipay/notify', '付款返回地址': 'https://merchant.invalid/billing',
      '应用私钥（PEM）': 'PRIVATE-QA-NEVER-REAL', '支付宝公钥（PEM）': 'PUBLIC-QA-NEVER-REAL', '当前管理员密码': 'QA-PASSWORD-NEVER-REAL' };
    for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
    assert.equal(await page.getByLabel('应用私钥（PEM）', { exact: true }).evaluate(el => el.classList.contains('alipay-masked')), true);
    await page.getByRole('button', { name: '校验并加密保存', exact: true }).click();
    await page.getByText('配置已加密保存，本地校验通过；尚未启用新版本收款。', { exact: true }).waitFor();
    assert.equal(configWrites.length, 1); assert.equal(configWrites[0].body.config.privateKey, fields['应用私钥（PEM）']);
    assert.equal(await page.getByLabel('应用私钥（PEM）', { exact: true }).inputValue(), '');
    assert.equal(await page.getByLabel('当前管理员密码', { exact: true }).inputValue(), '');
    assert.equal(configStatus.enabled, false, 'saving must not enable collection');
    await page.getByRole('combobox', { name: /使用配置版本/ }).selectOption(version);
    await page.getByLabel('启用新订单收款', { exact: true }).check();
    await page.getByRole('button', { name: '应用收款设置', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '确认应用', exact: true }).isDisabled(), true);
    assert.equal(configWrites.length, 1, 'confirmation must not submit before password');
    await page.getByLabel('确认管理员密码', { exact: true }).fill('QA-REAUTH-NEVER-REAL');
    await page.getByRole('button', { name: '确认应用', exact: true }).click();
    await page.getByText('收款设置已更新，请核实商户及支付宝授权状态。', { exact: true }).waitFor();
    assert.equal(configWrites.length, 2); assert.equal(configWrites[1].body.activeVersion, version);
    assert.equal(configWrites[1].body.revision, 0);
    assert.equal(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }).includes('NEVER-REAL')), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'config page overflows viewport');
    await page.getByRole('tab', { name: '支付宝接口配置', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: fileURLToPath(new URL(`config-${viewport.width}.png`, output)), fullPage: true });
    await page.getByLabel('应用私钥（PEM）', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: fileURLToPath(new URL(`config-form-${viewport.width}.png`, output)), fullPage: true });
    await page.getByLabel('应用私钥（PEM）', { exact: true }).fill('UNSAVED-NEVER-REAL');
    await page.getByRole('tab', { name: '支付宝与退款', exact: true }).click();
    await page.getByRole('tab', { name: '支付宝接口配置', exact: true }).click();
    await page.getByText('新增配置版本', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('应用私钥（PEM）', { exact: true }).inputValue(), '');
    assert.deepEqual(errors, []); console.log(`PASS payment UI ${viewport.width}x${viewport.height}: orders, refund guard, secure config save, explicit activation, input cleanup, storage, overflow, page errors`);
    await context.close();
  }
} finally { await browser.close(); }
