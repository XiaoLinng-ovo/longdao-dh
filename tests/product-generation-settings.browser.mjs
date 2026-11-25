import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.FISSION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/product-generation-settings/', import.meta.url);
await mkdir(output, { recursive: true });
const image = await readFile(new URL('../artifacts/fission-pipeline-fixture.png', import.meta.url));
const batchId = 'cccccccc-cccc-4ccc-bccc-cccccccccccc';
const defaults = { version: 1, durationSeconds: 5, aspectRatio: '9:16', resolution: '720p', targetPlatform: 'general', language: 'zh-CN', voiceover: true, soundEffects: false, preserveBrand: false, transitionMode: 'cut' };
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 } });
    try {
      const page = await context.newPage(), errors = [], writes = [];
      const items = [0, 1].map(index => ({
        id: 'item' + index, sourceVideoId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbb' + index, productId: 'product' + index,
        position: index, count: 1, revision: 1, draft: {}, generationOptions: defaults, state: 'pending', completed: 0,
        readiness: '', storyboardToken: null, storyboardConfirmed: false,
        source: { title: '水杯参考素材 ' + (index + 1), productName: '白色水杯', available: true }, tasks: [],
      }));
      const batch = { id: batchId, title: '商品生成设置回归', recreationSessionId: null, paused: false, stopped: false, status: 'waiting', planned: 2, completed: 0, items };
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
        if (!['GET', 'OPTIONS'].includes(method)) writes.push({ path, method });
        if (path === '/api/fixture.png' || path.endsWith('/cover')) return route.fulfill({ contentType: 'image/png', body: image });
        let data = { items: [], total: 0 };
        if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
        else if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (path === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '测试工作区' }];
        else if (path === '/api/v1/fission-batches/' + batchId) data = batch;
        else if (path.startsWith('/api/v1/fission-batches/' + batchId + '/items/') && method === 'PATCH') {
          const item = items.find(entry => path.endsWith('/' + entry.id)), body = request.postDataJSON();
          assert.equal(body.revision, item.revision);
          item.draft = { ...item.draft, ...body.draft }; item.revision++;
          item.generationOptions = item.draft.recreationOptions; data = batch;
        } else if (path.endsWith('/plan')) {
          const { stage, itemIds } = request.postDataJSON();
          data = { operationId: 'settings-plan', stage, total: 0, durationSeconds: 5, maxCredits: 10, available: 100, committed: false,
            specs: itemIds.map(itemId => ({ itemId, stage: 'storyboard', variant: 0, body: { parameters: { durationSeconds: 5, size: '720x1280', recreationOptions: items.find(item => item.id === itemId).draft.recreationOptions } } })), skipped: [] };
        } else if (path === '/api/v1/video-materials/selection-context') data = { products: items.map(item => ({ selectedId: item.productId, productId: item.productId, externalId: item.productId, title: '白色水杯', categoryPath: [] })) };
        else if (items.some(item => path === '/api/v1/video-materials/' + item.sourceVideoId)) data = { id: path.split('/').at(-1), productId: items.find(item => path.endsWith(item.sourceVideoId)).productId, title: '水杯参考视频', creatorName: '测试达人', platform: '本地上传', assetId: 'qa-asset', durationSeconds: 5, coverUrl: origin + '/api/fixture.png', metadata: { mediaValidated: true } };
        else if (path.startsWith('/api/v1/fission-pipeline/products/')) data = { name: '白色水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: [], hasMainImage: true, mainImageUrl: origin + '/api/fixture.png', revision: '1' };
        else if (path.endsWith('/video-config')) data = { configId: 'platform:video_generation', model: 'qa-model', connections: [], size: '720x1280', durationSeconds: 5, canEdit: false, canEditParameters: true };
        else if (path === '/api/v1/video-downloads/active') data = null;
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
      });
      await page.goto(origin + '/content-fission/batches/' + batchId);
      await page.getByRole('heading', { name: '商品生成设置回归', exact: true }).waitFor();
      const settings = page.getByRole('region', { name: '本条素材生成设置', exact: true });
      await settings.waitFor();
      const ratio = settings.getByLabel('画面比例', { exact: true });
      assert.deepEqual(await ratio.locator('option').evaluateAll(options => options.map(option => option.value)), ['9:16', '16:9', '1:1', '3:4', '4:3']);
      assert.equal(await page.locator('.fission-video-settings').count(), 0);
      assert.equal(await page.getByRole('region', { name: '逐版创作策略' }).count(), 0);
      for (const value of ['16:9', '1:1', '3:4', '4:3', '9:16', '1:1']) await ratio.selectOption(value);
      const resolution = settings.getByLabel('输出分辨率', { exact: true });
      assert.deepEqual(await resolution.locator('option').evaluateAll(options => options.map(option => option.value)), ['480p', '720p', '1080p']);
      assert.equal(await settings.getByLabel('发布平台', { exact: true }).count(), 0);
      for (const value of ['1080p', '720p', '480p']) await resolution.selectOption(value);
      await settings.getByLabel('口播与字幕语言', { exact: true }).selectOption('en-US');
      assert.equal(await settings.getByLabel('中文配音', { exact: true }).isChecked(), false);
      assert.equal(await settings.getByLabel('中文配音', { exact: true }).isDisabled(), true);
      await settings.getByLabel('转场音效', { exact: true }).check();
      await settings.getByLabel('保留品牌标识', { exact: true }).check();
      assert.equal(await page.getByTestId('content.storyboard.generate').isDisabled(), true);
      await settings.getByRole('button', { name: '取消品牌图片', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('[role="status"]')].some(el => el.textContent === '已保存'));
      assert.equal(items[0].draft.recreationOptions.aspectRatio, '1:1');
      assert.equal(items[0].draft.recreationOptions.resolution, '480p');
      assert.equal(items[0].draft.recreationOptions.targetPlatform, 'general');
      assert.equal(items[0].draft.recreationOptions.preserveBrand, false);
      assert.equal(items[1].draft.recreationOptions, undefined);
      await page.reload(); await settings.waitFor();
      assert.equal(await ratio.inputValue(), '1:1');
      assert.equal(await resolution.inputValue(), '480p');
      assert.equal(await settings.getByLabel('转场音效', { exact: true }).isChecked(), true);
      await page.getByRole('button', { name: '下一条素材', exact: true }).click();
      await page.getByText('当前素材 2/2', { exact: true }).waitFor();
      assert.equal(await ratio.inputValue(), '9:16');
      assert.equal(await resolution.inputValue(), '720p');
      await page.getByRole('button', { name: '上一条素材', exact: true }).click();
      await page.getByText('当前素材 1/2', { exact: true }).waitFor();
      assert.equal(await ratio.inputValue(), '1:1');
      assert.equal(await resolution.inputValue(), '480p');
      for (const control of await settings.locator('select, input[type="checkbox"]').all()) {
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1, 'clipped control at ' + width);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await settings.screenshot({ path: fileURLToPath(new URL('settings-' + width + '.png', output)) });
      await page.getByRole('button', { name: '批量操作', exact: true }).click();
      await page.getByRole('button', { name: '生成所选仿写脚本', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '确认仿写脚本创作', exact: true });
      await dialog.waitFor();
      const summary = await dialog.getByRole('list', { name: '本次计划的生成设置', exact: true }).innerText();
      assert.match(summary, /1:1/); assert.match(summary, /480p 导出/); assert.match(summary, /英语/);
      assert.doesNotMatch(summary, /发布平台|通用|抖音|快手|小红书|TikTok|YouTube/);
      await page.screenshot({ path: fileURLToPath(new URL('quote-' + width + '.png', output)), fullPage: true });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      assert.ok(writes.every(({path, method}) => (method === 'PATCH' && path.includes('/items/')) || path.endsWith('/plan') || path.endsWith('/selection-context') || path.endsWith('/asset-status')), JSON.stringify(writes));
      assert.deepEqual(errors, []);
      console.log('PASS ' + width + ': product settings, five ratios, three resolutions including 480p, no platform category, per-item persistence, reload, language/brand guards, frozen quote, no overflow or paid submissions');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
