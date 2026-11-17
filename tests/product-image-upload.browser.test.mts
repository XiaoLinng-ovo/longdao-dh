import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('browser uploads, reloads in the full-size dialog and saves without direct storage access', {
  skip: process.env.IMAGE_UPLOAD_BROWSER_TEST !== '1' || !process.env.DATABASE_URL, timeout: 120000,
}, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const browser = await chromium.launch({ headless: true });
  const storage = getObjectStorage(); const keys: string[] = [];
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), product = randomUUID();
  const vite = 'http://127.0.0.1:5173';
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Disposable image browser verification']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Disposable image browser verification']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Image verification account']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [product, workspace, 'Browser verification product']);
    const session = await createSession(user, workspace);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address(); assert.ok(address && typeof address !== 'string');
    const api = 'http://127.0.0.1:' + address.port;
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addCookies([{ name: 'ld_session', value: session.token, url: vite, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage(); const errors: string[] = [], privateRequests: string[] = [], uploads: number[] = [];
    const previewStatuses: number[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (path === '/api/v1/assets/images') uploads.push(response.status());
      if (/^\/api\/v1\/assets\/[a-f0-9-]+\/content$/.test(path)) previewStatuses.push(response.status());
    });
    let failFirstPreview = true;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.port === '9000') { privateRequests.push(url.origin); await route.abort(); return; }
      if (url.pathname.startsWith('/api/')) {
        if (failFirstPreview && /^\/api\/v1\/assets\/[a-f0-9-]+\/content$/.test(url.pathname)) {
          failFirstPreview = false;
          await route.fulfill({ status: 503, json: { error: { code: 'STORAGE_UNAVAILABLE' } } }); return;
        }
        const response = await route.fetch({ url: api + url.pathname + url.search });
        await route.fulfill({ response }); return;
      }
      if (url.pathname === '/__product-image-upload-verification') {
        const fixture = fileURLToPath(new URL('./fixtures/product-image-upload-preview.tsx', import.meta.url)).replaceAll('\\', '/');
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div>
          <script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script>
          <script type="module" src="/@fs/${fixture}"></script></html>` }); return;
      }
      await route.continue();
    });
    await page.goto(vite + '/__product-image-upload-verification?productId=' + product);
    const input = page.getByLabel('真实商品图片（选填）'); await input.waitFor();
    await page.waitForFunction(() => document.querySelector('input[type="file"]')?.matches(':enabled'));
    const base64 = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 256;
      const drawing = canvas.getContext('2d')!; drawing.fillStyle = '#4f9f93'; drawing.fillRect(0, 0, 256, 256);
      drawing.fillStyle = '#fff'; drawing.fillRect(80, 40, 96, 160);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await input.setInputFiles({ name: 'product.jpeg', mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') });
    await page.getByText('图片暂时无法读取，请重试').waitFor();
    await page.getByRole('button', { name: '查看大图：真实商品图片 1' }).click();
    const dialog = page.getByRole('dialog', { name: '真实商品图片 1' });
    await dialog.getByRole('status').filter({ hasText: '图片暂时无法读取' }).waitFor();
    assert.deepEqual(previewStatuses, [503]);
    await page.screenshot({ path: fileURLToPath(new URL('../artifacts/fission-reference-preview-reload.png', import.meta.url)), fullPage: true });
    await dialog.getByRole('button', { name: '重新加载图片' }).click();
    const full = dialog.getByAltText('真实商品图片 1大图');
    await full.waitFor({ timeout: 15000 }).catch(async error => {
      console.error(JSON.stringify({ uploads, previewStatuses, privateRequests, errors, pageText: await page.locator('body').innerText() }));
      await page.screenshot({ path: fileURLToPath(new URL('../artifacts/fission-reference-preview-error.png', import.meta.url)), fullPage: true });
      throw error;
    });
    const imageUrl = await full.getAttribute('src');
    assert.match(imageUrl!, /^blob:/);
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog[open] img')?.naturalWidth === 256);
    await page.screenshot({ path: fileURLToPath(new URL('../artifacts/fission-reference-preview-browser.png', import.meta.url)), fullPage: true });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.getByAltText('真实商品图片 1', { exact: true }).getAttribute('src'), imageUrl);
    assert.deepEqual(previewStatuses, [503, 200]);
    await page.getByLabel('商品外观约束').fill('White rectangular product on a green background');
    await page.getByLabel(/已确认的商品事实/).fill('White rectangular product');
    await page.getByRole('button', { name: '确认并保存商品资料' }).click();
    await page.getByText('商品资料已保存', { exact: true }).waitFor();
    const stored = (await query('SELECT object_key,mime_type,byte_size FROM assets WHERE workspace_id=$1', [workspace]))!.rows;
    keys.push(...stored.map(row => row.object_key));
    assert.equal(stored.length, 1); assert.equal(stored[0].mime_type, 'image/jpeg');
    assert.equal(Number(stored[0].byte_size), Buffer.from(base64, 'base64').length);
    assert.deepEqual(uploads, [201]); assert.deepEqual(privateRequests, []); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ browserUploadStatus: uploads[0], previewStatuses, previewNaturalWidth: 256, saved: true, privateStorageRequests: privateRequests.length, pageErrors: errors.length }));
  } finally {
    await browser.close(); await app.close();
    const remaining = await query('SELECT object_key FROM assets WHERE workspace_id=$1', [workspace]);
    for (const key of new Set([...keys, ...(remaining?.rows.map(row => row.object_key) ?? [])])) await storage.deleteObject(storage.defaultBucket, key);
    await dispose();
  }
});
