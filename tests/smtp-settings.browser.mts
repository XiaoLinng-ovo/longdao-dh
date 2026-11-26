import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mock } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import nodemailer from 'nodemailer';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { savePlatformSmtpConfig } from '../apps/server/src/modules/settings/smtp.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const dispose = await billingTestDatabase();
const envNames = ['VITE_API_MODE', 'VITE_API_BASE_URL', 'REDIS_URL'];
const previous = Object.fromEntries(envNames.map(key => [key, process.env[key]]));
process.env.VITE_API_MODE = 'server';
process.env.VITE_API_BASE_URL = 'same-origin';
delete process.env.REDIS_URL;
let fail = false;
let mailCount = 0;
const transport = mock.method(nodemailer, 'createTransport', () => ({
  verify: async () => { if (fail) throw Error('private-smtp-password auth fixture@browser.test'); },
  sendMail: async () => { mailCount++; return { accepted: ['test@browser.test'] }; },
  close: () => {},
}) as any);
const app = buildApp();
app.log.level = 'silent';
const web = await createServer({ root: fileURLToPath(new URL('../apps/web/', import.meta.url)), server: { host: '127.0.0.1', port: 5191, strictPort: false } });
const browser = await chromium.launch({ headless: true });
const output = new URL('../artifacts/smtp-settings/', import.meta.url);
await mkdir(output, { recursive: true });
const results: unknown[] = [];
try {
  const id = randomUUID(), workspace = randomUUID(), organization = randomUUID();
  await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organization, '邮箱验证企业']);
  await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, organization, '邮箱验证空间']);
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, 'admin@browser.test', '邮箱测试管理员']);
  await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
  await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [id, workspace]);
  const session = await createSession(id, workspace);
  await web.listen();
  const base = web.resolvedUrls!.local[0];
  console.log('SMTP_BROWSER_TEST_URL=' + base);
  for (const width of [1440, 390, 320]) {
    fail = false;
    await query('TRUNCATE platform_smtp_diagnostics');
    await savePlatformSmtpConfig({ host: 'smtp.browser.test', port: 465, secure: true, username: 'sender@browser.test', sender: 'sender@browser.test', senderName: '邮箱验证', replyTo: '', password: 'browser-fixture-secret' }, id, randomUUID(), workspace);
    const context = await browser.newContext({ viewport: { width, height: 960 } });
    await context.addCookies([{ name: 'ld_session', value: session.token, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }, { name: 'ld_csrf', value: 'browser-csrf', domain: '127.0.0.1', path: '/', sameSite: 'Lax' }]);
    await context.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url());
      const response = await app.inject({ method: request.method() as any, url: url.pathname + url.search, headers: await request.allHeaders(), ...(request.postData() ? { payload: request.postData()! } : {}) });
      await route.fulfill({ status: response.statusCode, contentType: 'application/json', body: response.body });
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(base + 'settings/smtp');
      await page.getByText('已完整', { exact: true }).waitFor();
      assert.equal(await page.getByText('未测试', { exact: true }).count(), 2);
      await page.getByRole('button', { name: '测试连接', exact: true }).click();
      await page.locator('.smtp-status dd[data-state=passed]').first().waitFor();
      assert.equal(mailCount, width === 1440 ? 0 : width === 390 ? 1 : 2);
      await page.getByLabel('收件人邮箱', { exact: true }).fill('test@browser.test');
      await page.getByRole('button', { name: '发送测试邮件', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.smtp-status dd')].filter(node => node.textContent?.includes('已通过')).length === 2);
      await page.screenshot({ path: fileURLToPath(new URL('passed-' + width + '.png', output)), fullPage: true });
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.smtp-status time').length === 2);
      await page.getByLabel('发件人名称', { exact: true }).fill('已更新邮箱 ' + width);
      assert.equal(await page.getByText('待保存后测试', { exact: true }).count(), 2);
      await page.getByRole('button', { name: '保存邮箱配置', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.smtp-status dd')].filter(node => node.textContent === '未测试').length === 2);
      await page.locator('.toast').waitFor({ state: 'hidden', timeout: 6000 });
      fail = true;
      await page.getByRole('button', { name: '测试连接', exact: true }).click();
      await page.locator('.smtp-status dd[data-state=failed]').waitFor();
      await page.locator('.toast').waitFor();
      assert.ok(!(await page.locator('body').innerText()).includes('private-smtp-password'));
      await page.locator('.toast').waitFor({ state: 'hidden', timeout: 6000 });
      assert.ok((await page.locator('.smtp-settings-panel [role=alert]').innerText()).includes('连接测试失败'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'horizontal overflow at ' + width);
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: fileURLToPath(new URL('failed-' + width + '.png', output)), fullPage: true });
      results.push({ width, status: 'passed', flows: ['configuration-source', 'connection-only', 'test-email-submission', 'persisted-test-status', 'invalidate-after-save', 'redacted-failure-toast'], pageErrors: errors });
    } catch (error) {
      await page.screenshot({ path: fileURLToPath(new URL('failure-' + width + '.png', output)), fullPage: true });
      console.error({ width, url: page.url(), body: (await page.locator('body').innerText()).slice(0, 4000) });
      throw error;
    } finally { await context.close(); }
  }
  const independentId = randomUUID();
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [independentId, 'independent-admin@browser.test', '独立平台管理员']);
  await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [independentId]);
  const independentSession = await createSession(independentId, null);
  const independent = await browser.newContext({ viewport: { width: 390, height: 960 } });
  let enterpriseSettingsRequested = false;
  await independent.addCookies([{ name: 'ld_session', value: independentSession.token, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }, { name: 'ld_csrf', value: 'browser-csrf', domain: '127.0.0.1', path: '/', sameSite: 'Lax' }]);
  await independent.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/api/v1/settings') enterpriseSettingsRequested = true;
    const response = await app.inject({ method: request.method() as any, url: url.pathname + url.search, headers: await request.allHeaders(), ...(request.postData() ? { payload: request.postData()! } : {}) });
    await route.fulfill({ status: response.statusCode, contentType: 'application/json', body: response.body });
  });
  try {
    const page = await independent.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + 'settings');
    await page.waitForURL('**/settings/smtp');
    await page.getByText('已完整', { exact: true }).waitFor();
    assert.equal(enterpriseSettingsRequested, false);
    assert.equal(await page.locator('.smtp-settings-panel [role=alert]').count(), 0);
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).count(), 1);
    assert.equal(await page.getByRole('complementary', { name: '设置分页' }).getByRole('link').count(), 1);
    fail = false;
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/v1/settings/smtp/verify') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    assert.equal((await submitted).status(), 200);
    await page.waitForFunction(() => document.querySelector('.smtp-status dd[data-state=passed]') !== null && document.querySelector('.smtp-status dd[data-state=failed]') === null);
    assert.equal(await page.locator('.smtp-settings-panel [role=alert]').count(), 0);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: fileURLToPath(new URL('independent-admin-390.png', output)), fullPage: true });
    results.push({ width: 390, status: 'passed', flows: ['account-only-global-mail', 'no-enterprise-settings-request'], pageErrors: errors });
  } finally { await independent.close(); }
  await writeFile(new URL('report.json', output), JSON.stringify({ results, realMailSent: false }, null, 2));
  console.log(JSON.stringify({ results, realMailSent: false }));
} finally {
  await browser.close();
  await web.close();
  await app.close();
  transport.mock.restore();
  for (const name of envNames) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
  await dispose();
}
