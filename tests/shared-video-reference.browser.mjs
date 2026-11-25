import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Intercept all API traffic: this exercises the UI without changing business data.
const origin = process.env.VIDEO_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/shared-video-reference/', import.meta.url);
await mkdir(output, { recursive: true });
const sourceId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const materialId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const productId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const batchId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
const assetId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
const source = { id: sourceId, workspaceId: 'public', productId, assetId: null, title: '公共视频关联验证',
  creatorName: '测试达人', platform: '抖音', durationSeconds: 44, views: 12000, conversionRate: 3,
  reviewStatus: 'approved', ingestState: 'shared_ready', sourceUrl: 'https://www.douyin.com/video/123',
  previewUrl: '/api/v1/video-materials/' + sourceId + '/media',
  createdAt: new Date().toISOString(), metadata: { mediaValidated: true, downloadStatus: 'downloaded' } };
const local = { ...source, id: materialId, workspaceId: 'qa-workspace', assetId, ingestState: 'workspace_linked' };
const fissionId = 'ffffffff-ffff-4fff-afff-ffffffffffff';
const fission = { id: fissionId, title: '关联素材验证', status: 'draft', paused: false, stopped: false, planned: 1, completed: 0,
  items: [{ id: 'qa-item', sourceVideoId: materialId, productId, position: 0, count: 1, revision: 1,
    draft: {}, state: 'pending', completed: 0, readiness: '', storyboardToken: null, storyboardConfirmed: false,
    source: { title: source.title, creatorName: source.creatorName, platform: source.platform, productName: '测试商品', available: true }, tasks: [] }] };
const batch = { id: batchId, workspaceId: 'qa-workspace', purpose: 'selection', ready: true,
  selection: { sourceIds: [sourceId], productIds: [] }, agent: { state: 'idle', online: true, detail: '' },
  browserAgent: { state: 'offline', online: false, detail: 'Browser offline' },
  jobs: [{ id: 'qa-job', batchId, sourceId, productId, materialId, title: source.title, mode: 'direct',
    status: 'succeeded', preparationMethod: 'shared_reference', attempts: 0, error: null }] };
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [], writes = [];
    let created = false, localRequested = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (!['GET', 'OPTIONS'].includes(request.method())) writes.push(path);
      let data = { items: [], total: 0 };
      if (path === '/api/health') data = { status: 'ok', database: 'connected' };
      else if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
      else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' }, dataSources: { productSelectionSource: 'doubao_search' } };
      else if (path === '/api/v1/video-materials') data = { items: [source], total: 1, includeLegacyCatalogue: false };
      else if (path === '/api/v1/video-materials/' + materialId) { data = local; localRequested = true; }
      else if (path === '/api/v1/video-materials/selection-context') data = { products: [{ selectedId: productId, productId, externalId: 'qa-product', title: '测试商品', categoryPath: [] }] };
      else if (path === '/api/v1/fission-batches' && request.method() === 'POST') {
        assert.deepEqual(request.postDataJSON().sourceIds, [materialId]); data = fission;
      }
      else if (path === '/api/v1/fission-batches/' + fissionId) data = fission;
      else if (path === '/api/v1/fission-pipeline/products/' + productId) data = { name: '测试商品', facts: ['已核对的商品事实'], appearance: '', prohibitedClaims: '', imageAssetIds: [], hasMainImage: false, revision: 1 };
      else if (path === '/api/v1/fission-pipeline/video-config') data = { configId: 'platform:video_generation', model: 'qa-video-model', connections: [], size: '720x1280', durationSeconds: 5, canEdit: false, canEditParameters: true };
      else if (path === '/api/v1/video-downloads/active') data = null;
      else if (path === '/api/v1/video-downloads' && request.method() === 'POST') {
        const body = request.postDataJSON();
        assert.deepEqual(body.sourceIds, [sourceId]);
        assert.equal(body.purpose, 'selection');
        created = true; data = batch;
      }
      else if (path === '/api/v1/video-downloads/' + batchId + '/acknowledge') data = { id: batchId };
      else if (path.includes('favorites')) data = [];
      else if (path.includes('workspaces')) data = [{ id: 'qa-workspace', name: '测试工作区' }];
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
    });
    await page.goto(origin + '/video-materials');
    await page.getByTestId('video.ingest.' + sourceId).waitFor().catch(async error => {
      console.error(await page.locator('body').innerText());
      await page.screenshot({ path: fileURLToPath(new URL('failure-' + viewport.width + '.png', output)), fullPage: true });
      throw error;
    });
    assert.match(await page.getByTestId('video.ingest.' + sourceId).innerText(), /公共库已保存/);
    await page.getByTestId('video.select.' + sourceId).click();
    const confirm = page.getByTestId('video.confirm');
    await confirm.waitFor();
    assert.equal(await confirm.isEnabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: fileURLToPath(new URL('selection-' + viewport.width + '.png', output)), fullPage: true });
    await confirm.click();
    await page.waitForURL('**/content-fission/batches/' + fissionId);
    await page.waitForFunction(() => !document.querySelector('.route-loading'));
    await page.getByRole('heading', { name: source.title, exact: true }).waitFor();
    await page.getByText('已核对的商品事实', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(created, true); assert.equal(localRequested, true);
    assert.equal(await page.getByText('专用浏览器：未连接', { exact: true }).count(), 0);
    assert.equal(writes.some(path => /upload|generation-tasks|analyze/.test(path)), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: fileURLToPath(new URL('fission-' + viewport.width + '.png', output)), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('PASS shared video UI ' + viewport.width + ': public readiness, association, local fission source, no upload or AI call, no overflow');
    await context.close();
  }
} finally { await browser.close(); }
