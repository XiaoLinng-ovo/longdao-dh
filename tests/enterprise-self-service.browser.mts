import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

const output = new URL('../artifacts/enterprise-self-service/', import.meta.url);
await mkdir(output, { recursive: true });
const dispose = await billingTestDatabase(), restore = useTestEmailVerificationSecret();
const app = buildApp(); app.log.level = 'silent';
const browser = await chromium.launch({ headless: true });
const results: unknown[] = [], password = 'Browser-Self-Service-123';
let ip = 20;
async function connect(context: BrowserContext) {
  const address = '192.0.2.' + ip++;
  await context.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const response = await app.inject({ method: request.method() as 'GET', url: url.pathname + url.search, headers: await request.allHeaders(), remoteAddress: address, ...(request.postData() ? { payload: request.postData()! } : {}) });
    for (const cookie of response.cookies) await context.addCookies([{ name: cookie.name, value: cookie.value, domain: '127.0.0.1', path: '/', httpOnly: cookie.httpOnly ?? false, sameSite: 'Lax', ...(cookie.maxAge === 0 ? { expires: 1 } : {}) }]);
    const headers = Object.fromEntries(Object.entries(response.headers).filter(([key]) => ['access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers', 'x-csrf-token'].includes(key)).map(([key, value]) => [key, String(value)]));
    await route.fulfill({ status: response.statusCode, contentType: String(response.headers['content-type'] ?? 'application/json'), headers, body: response.body });
  });
}
async function screenshot(page: Page, label: string, width: number) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'horizontal overflow: ' + label + ' ' + width);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  await page.screenshot({ path: fileURLToPath(new URL(label + '-' + width + '.png', output)), fullPage: true });
}
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 960 } }), guest = await browser.newContext({ viewport: { width, height: 960 } });
    await connect(context); await connect(guest);
    const page = await context.newPage(), joined = await guest.newPage(), errors: string[] = [];
    for (const item of [page, joined]) item.on('pageerror', error => errors.push(error.message));
    const email = 'founder-' + width + '@browser.test', successor = 'successor-' + width + '@browser.test';
    try {
      await createRegistrationVerificationCode(email);
      await page.goto('http://127.0.0.1:5173/register');
      await page.getByTestId('register.displayName').fill('自助创始人');
      await page.getByTestId('register.email').fill(email);
      await page.getByTestId('register.verificationCode').fill('123456');
      await page.getByTestId('register.password').fill(password);
      await page.getByTestId('register.confirmPassword').fill(password);
      await screenshot(page, 'registration', width);
      await page.getByTestId('register.submit').click();
      await page.getByRole('heading', { name: '选择企业归属' }).waitFor();
      const founder = (await query('SELECT id FROM users WHERE email=$1', [email]))!.rows[0].id;
      assert.equal((await query('SELECT count(*)::int n FROM memberships WHERE user_id=$1', [founder]))!.rows[0].n, 0);
      await page.getByRole('button', { name: '打开用户信息' }).click();
      await page.getByRole('link', { name: '账户信息' }).waitFor();
      await screenshot(page, 'onboarding-profile', width);
      await page.getByRole('link', { name: '账户信息', exact: true }).click();
      await page.getByRole('heading', { name: '账户信息', exact: true }).waitFor();
      await page.getByRole('button', { name: '修改联系电话', exact: true }).click();
      await page.getByLabel('联系电话', { exact: true }).fill('13800138000');
      await page.getByRole('button', { name: '保存联系电话', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '联系电话已更新' }).waitFor();
      await screenshot(page, 'unassigned-account', width);
      await page.getByRole('link', { name: '返回企业入驻', exact: true }).click();
      await page.getByRole('button', { name: '创建企业', exact: true }).click();
      await page.getByLabel('企业名称', { exact: true }).fill('浏览器自助企业 ' + width);
      await page.getByRole('button', { name: '创建并进入企业' }).click();
      await page.waitForURL('http://127.0.0.1:5173/');
      await page.goto('http://127.0.0.1:5173/enterprise');
      await page.getByRole('tab', { name: '企业设置' }).click();
      await page.getByLabel('企业名称', { exact: true }).fill('改名后的企业 ' + width);
      await page.getByRole('button', { name: '保存名称' }).click();
      await page.getByRole('status').filter({ hasText: '企业名称已更新' }).waitFor();
      await screenshot(page, 'enterprise-settings', width);
      await page.getByRole('tab', { name: '成员管理' }).click();
      await page.getByLabel('员工邮箱', { exact: true }).fill(successor);
      await page.getByRole('button', { name: '创建邀请' }).click();
      const codeInput = page.getByLabel('企业邀请码', { exact: true });
      await codeInput.waitFor();
      const code = await codeInput.inputValue();
      await createRegistrationVerificationCode(successor);
      await joined.goto('http://127.0.0.1:5173/join-enterprise#code=' + code);
      await joined.getByLabel('姓名', { exact: true }).fill('接任管理员');
      await joined.getByLabel('邮箱验证码', { exact: true }).fill('123456');
      await joined.getByLabel('设置密码（至少 12 位）', { exact: true }).fill(password);
      await joined.getByLabel('确认密码', { exact: true }).fill(password);
      await screenshot(joined, 'invited-email-verification', width);
      await joined.getByRole('button', { name: '创建账号并加入企业', exact: true }).click();
      await joined.waitForURL('http://127.0.0.1:5173/');
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      const promote = page.getByRole('button', { name: '调整 ' + successor + ' 角色', exact: true });
      await promote.waitFor(); page.once('dialog', dialog => dialog.accept()); await promote.click();
      await page.getByRole('status').filter({ hasText: '已保存' }).waitFor();
      await page.getByRole('tab', { name: '企业设置' }).click();
      const member = (await query('SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1', [successor]))!.rows[0].id;
      await page.getByLabel('接任成员', { exact: true }).selectOption(member);
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: '确认交接', exact: true }).click();
      await page.waitForURL('http://127.0.0.1:5173/');
      assert.equal((await query('SELECT u.email FROM billing_accounts b JOIN users u ON u.id=b.owner_user_id WHERE u.email=$1', [successor]))!.rows[0].email, successor);
      await page.goto('http://127.0.0.1:5173/account');
      await page.getByRole('button', { name: '退出企业', exact: true }).waitFor();
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: '退出企业', exact: true }).click();
      await page.getByRole('heading', { name: '选择企业归属' }).waitFor();
      await screenshot(page, 'after-leave', width);
      await joined.goto('http://127.0.0.1:5173/enterprise');
      await joined.getByRole('tab', { name: '企业设置' }).click();
      await joined.getByRole('button', { name: '退出企业', exact: true }).waitFor();
      joined.once('dialog', dialog => dialog.accept());
      await joined.getByRole('button', { name: '退出企业', exact: true }).click();
      await joined.getByRole('alert').filter({ hasText: '请先交接' }).waitFor();
      await screenshot(joined, 'last-admin-protection', width);
      assert.deepEqual(errors, []);
      results.push({ width, accountOnlySignup: true, unassignedAccountEdit: true, createEnterprise: true, rename: true, invitedEmailVerified: true, promoteAdmin: true, handoverBillingOwner: true, leave: true, lastAdminProtected: true, noOverflow: true, noPageErrors: true });
      console.log('PASS self-service browser ' + width);
    } catch (error) {
      await page.screenshot({ path: fileURLToPath(new URL('failure-' + width + '.png', output)), fullPage: true });
      await writeFile(new URL('failure-' + width + '.json', output), JSON.stringify({ errors, text: await page.locator('body').innerText(), guestText: await joined.locator('body').innerText() }, null, 2));
      throw error;
    } finally { await context.close(); await guest.close(); }
  }
  await writeFile(new URL('browser-report.json', output), JSON.stringify({ noLiveDatabaseWrites: true, realHandlers: true, results }, null, 2));
} finally { await browser.close(); await app.close(); await dispose(); restore(); }
