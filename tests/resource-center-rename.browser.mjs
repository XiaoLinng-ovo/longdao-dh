import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// API fixtures isolate this UI regression from production data and generation jobs.
const origin = process.env.RESOURCE_CENTER_UI_URL ?? 'http://127.0.0.1:5174';
const output = new URL('../artifacts/resource-center-rename/', import.meta.url);
await mkdir(output, { recursive: true });
const cover = await readFile(new URL('../demo/assets/covers/skincare1.jpg', import.meta.url));
const timestamp = '2026-11-19T01:00:00Z';
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: width > 600 ? 1000 : 844 } });
    try {
      const page = await context.newPage(), errors = [], mutations = [];
      const items = ['image', 'video', 'ai-video'].map((category, index) => ({
        id: 'qa-' + index, title: ['护肤产品主图', '产品展示视频', 'AI裂变成片'][index], category,
        assetId: 'asset-' + index, materialId: null, generationTaskId: null, variantIndex: null,
        subtype: null, productId: null, coverUrl: '/api/v1/qa-cover', savedAt: timestamp, createdAt: timestamp,
        sources: [{ type: 'upload', id: 'source-' + index, slot: 'default', createdAt: timestamp }],
        favorite: false, liked: false, width: 720, height: 1280, durationSeconds: null,
        mimeType: category === 'image' ? 'image/jpeg' : 'video/mp4', byteSize: cover.length, status: 'ready',
        permittedActions: { preview: true, download: true, openWorkspace: false },
      }));
      let failRename = false;
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        const url = new URL(request.url());
        if (path === '/api/v1/qa-cover' || path.endsWith('/content')) return route.fulfill({ contentType: 'image/jpeg', body: cover });
        let data = { items: [], total: 0 }, status = 200, error = null;
        if (!['GET', 'HEAD'].includes(request.method())) mutations.push({ method: request.method(), path });
        if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
        else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (path === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '资源重命名测试空间' }];
        else if (path === '/api/v1/products') data = [];
        else if (path === '/api/v1/resource-center/summary') data = { categories: { image: 1, video: 1, 'ai-video': 1 }, total: 3 };
        else if (path === '/api/v1/resource-center/items') {
          const found = items.filter(item => item.category === url.searchParams.get('category'));
          data = { items: found, total: found.length, pageInfo: { hasMore: false, nextCursor: null } };
        } else if (path.startsWith('/api/v1/resource-center/items/')) {
          const item = items.find(entry => path.endsWith('/' + entry.id));
          assert.ok(item);
          if (request.method() === 'PATCH') {
            if (failRename) { status = 503; error = { message: '测试名称保存失败' }; }
            else { item.title = request.postDataJSON().title; data = { id: item.id, title: item.title }; }
          } else data = item;
        }
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ data: error ? null : data, error }) });
      });
      await page.goto(origin + '/resource-center');
      const heading = page.getByRole('heading', { name: items[0].title, exact: true });
      await heading.waitFor();
      await page.waitForFunction(() => document.querySelector('.rc-cover img')?.naturalWidth > 0);
      assert.equal(await page.locator('.rc-provenance,.rc-spec').count(), 0);
      assert.equal(await heading.evaluate(element => getComputedStyle(element).textDecorationLine), 'underline');
      await page.screenshot({ path: fileURLToPath(new URL('gallery-' + width + '.png', output)), fullPage: true });
      await heading.dblclick();
      const input = page.getByRole('textbox', { name: '资源名称', exact: true });
      assert.equal(await input.inputValue(), items[0].title);
      assert.equal(await input.evaluate(element => document.activeElement === element && element.selectionEnd === element.value.length), true);
      await input.fill('  我的商品参考图  '); await input.press('Enter');
      await page.getByRole('heading', { name: '我的商品参考图', exact: true }).waitFor();
      await page.locator('.toast').filter({ hasText: '资源名称已更新' }).waitFor();
      await page.locator('.toast').waitFor({ state: 'detached', timeout: 5000 });
      await page.getByRole('button', { name: '重命名 我的商品参考图', exact: true }).click();
      await input.fill('取消的名称'); await input.press('Escape');
      assert.equal(await page.getByRole('heading', { name: '我的商品参考图', exact: true }).count(), 1);
      failRename = true;
      await page.getByRole('button', { name: '重命名 我的商品参考图', exact: true }).click();
      await input.fill('失败后保留的名称'); await input.press('Enter');
      await page.locator('.rc-name [role="alert"]').filter({ hasText: '资源重命名失败：服务暂时不可用，请稍后重试' }).waitFor();
      await page.locator('.toast').filter({ hasText: '资源重命名失败：服务暂时不可用，请稍后重试' }).waitFor();
      assert.equal(await input.inputValue(), '失败后保留的名称');
      await page.screenshot({ path: fileURLToPath(new URL('failure-' + width + '.png', output)), fullPage: true });
      await page.locator('.toast').waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.locator('.rc-name [role="alert"]').count(), 1);
      failRename = false;
      const longTitle = '商品参考图'.repeat(40);
      await input.fill(longTitle);
      assert.equal(await input.getAttribute('maxlength'), '200');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL('editing-' + width + '.png', output)), fullPage: true });
      await page.getByRole('button', { name: '保存名称', exact: true }).click();
      await page.getByRole('heading', { name: longTitle, exact: true }).waitFor();
      await page.reload();
      await page.getByRole('heading', { name: longTitle, exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      for (const [tab, item] of [['视频素材', items[1]], ['AI视频', items[2]]]) {
        await page.getByRole('tab', { name: new RegExp(tab) }).click();
        await page.getByRole('button', { name: '重命名 ' + item.title, exact: true }).click();
        await input.fill(tab + '新名称'); await input.press('Enter');
        await page.getByRole('heading', { name: tab + '新名称', exact: true }).waitFor();
      }
      assert.ok(mutations.every(entry => entry.method === 'PATCH' && entry.path.startsWith('/api/v1/resource-center/items/')));
      assert.deepEqual(errors, []);
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      results.push({ width, underline: true, doubleClick: true, pencil: true, enterSave: true, escapeCancel: true,
        retainedFailedDraft: true, transientFailureToast: true, longTitleNoOverflow: true, allCategories: true, errors });
      console.log('PASS inline resource rename browser ' + width);
    } finally { await context.close(); }
  }
  await writeFile(new URL('report.json', output), JSON.stringify({ mode: 'isolated API fixtures; no production writes', results }, null, 2));
} finally { await browser.close(); }
