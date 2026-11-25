import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.RESOURCE_CENTER_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/resource-retention/', import.meta.url);
await mkdir(output, {recursive: true});
const cover = await readFile(new URL('../demo/assets/covers/skincare1.jpg', import.meta.url));
const base = Date.parse('2026-11-20T00:00:00Z'), day = 86400000;
const browser = await chromium.launch({headless: true});
const results = [];
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({viewport: {width, height: width > 600 ? 1000 : 844}});
    const page = await context.newPage(), errors = [], writes = [];
    try {
      let elapsed = 0;
      await page.clock.setFixedTime(new Date(base));
      const items = ['image', 'video', 'ai-video'].flatMap((category, categoryIndex) => [14, 3].map((days, index) => ({
        id: `${category}-${index}`, title: ['商品主图', '展示视频', 'AI成片'][categoryIndex] + (index ? '临期' : '常规'), category,
        assetId: `${category}-${index}`, materialId: null, generationTaskId: null, variantIndex: null, subtype: null, productId: null,
        coverUrl: '/api/v1/qa-cover', savedAt: new Date(base - (15 - days) * day).toISOString(),
        expiresAt: new Date(base + days * day).toISOString(), createdAt: new Date(base).toISOString(),
        sources: [{type: 'upload', id: `${category}-${index}`, slot: '', createdAt: new Date(base).toISOString()}],
        favorite: false, liked: false, width: 720, height: 1280, durationSeconds: null,
        mimeType: category === 'image' ? 'image/jpeg' : 'video/mp4', byteSize: cover.length, status: 'ready',
        permittedActions: {preview: true, download: true, openWorkspace: false},
      })));
      items.push({...items[0], id: 'expiry-boundary', title: '即将到期测试图', expiresAt: new Date(base + 2000).toISOString()});
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname;
        if (!['GET', 'HEAD'].includes(request.method())) writes.push(path);
        if (path === '/api/v1/qa-cover' || path.endsWith('/content')) return route.fulfill({contentType: 'image/jpeg', body: cover});
        const available = items.filter(item => Date.parse(item.expiresAt) > base + elapsed);
        let data = {items: [], total: 0};
        if (path === '/api/health') data = {status: 'healthy', database: 'connected'};
        else if (path === '/api/auth/me') data = {id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营'};
        else if (path === '/api/v1/settings/public') data = {general: {platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY'}};
        else if (path === '/api/v1/workspaces') data = [{id: 'qa-workspace', name: '保留期测试空间'}];
        else if (path === '/api/v1/products') data = [];
        else if (path === '/api/v1/resource-center/summary') data = {categories: Object.fromEntries(['image', 'video', 'ai-video'].map(category => [category, available.filter(item => item.category === category).length])), total: available.length};
        else if (path === '/api/v1/resource-center/items') {
          const found = available.filter(item => item.category === url.searchParams.get('category'));
          data = {items: found, total: found.length, pageInfo: {hasMore: false, nextCursor: null}};
        } else if (path.startsWith('/api/v1/resource-center/items/')) data = available.find(item => path.endsWith('/' + item.id));
        await route.fulfill({contentType: 'application/json', body: JSON.stringify({data, error: null})});
      });
      await page.goto(origin + '/resource-center');
      await page.getByRole('heading', {name: '即将到期测试图', exact: true}).waitFor();
      elapsed = 2000;
      await page.clock.setFixedTime(new Date(base + elapsed));
      await page.getByRole('heading', {name: '即将到期测试图', exact: true}).waitFor({state: 'detached'});
      for (const [index, tab] of ['图片', '视频素材', 'AI视频'].entries()) {
        await page.getByRole('tab', {name: new RegExp(tab)}).click();
        const normal = page.locator('.rc-item').filter({hasText: ['商品主图常规', '展示视频常规', 'AI成片常规'][index]});
        const urgent = page.locator('.rc-item').filter({hasText: ['商品主图临期', '展示视频临期', 'AI成片临期'][index]});
        await normal.waitFor(); await urgent.waitFor();
        assert.equal(await normal.locator('.rc-retention').innerText(), '剩余 14 天');
        assert.equal(await urgent.locator('.rc-retention').innerText(), '剩余 3 天，请及时下载保存');
        await page.waitForFunction(() => [...document.querySelectorAll('.rc-cover img')].every(image => image.naturalWidth > 0));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.equal(await urgent.locator('.rc-retention').evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
        if (width < 600) await urgent.scrollIntoViewIfNeeded();
        await page.screenshot({path: fileURLToPath(new URL(`gallery-${width}-${index}.png`, output)), fullPage: true});
        if (index === 0) {
          await urgent.getByRole('button', {name: '查看 商品主图临期', exact: true}).click();
          await page.locator('.rc-dialog .rc-retention').waitFor();
          assert.equal(await page.locator('.rc-dialog .rc-retention').innerText(), '剩余 3 天，请及时下载保存');
          await page.getByRole('button', {name: '关闭', exact: true}).click();
        }
      }
      assert.deepEqual(errors, []); assert.deepEqual(writes, []);
      results.push({width, categories: 3, expiryBoundary: true, overflow: false});
    } catch (error) {
      console.error(JSON.stringify({width, url: page.url(), errors, body: await page.locator('body').innerText()}));
      await page.screenshot({path: fileURLToPath(new URL(`failure-${width}.png`, output)), fullPage: true});
      throw error;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
console.log(JSON.stringify(results, null, 2));
