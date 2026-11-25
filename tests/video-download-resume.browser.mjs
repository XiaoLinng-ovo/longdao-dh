import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// All API calls are intercepted; this never starts real downloads or paid generation.
const origin = process.env.VIDEO_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/video-download-resume/', import.meta.url);
await mkdir(output, { recursive: true });
const sourceId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const productId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const batchId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
const newBatchId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
const source = { id: sourceId, workspaceId: 'qa-workspace', productId, assetId: null, title: '历史素材恢复验证',
  creatorName: '测试达人', platform: '抖音', durationSeconds: 44, views: 12000, conversionRate: 3,
  reviewStatus: 'approved', ingestState: 'not_ready', sourceUrl: 'https://www.douyin.com/video/123',
  createdAt: new Date().toISOString(), metadata: { downloadStatus: 'link_only' } };
const pausedBatch = () => ({ id: batchId, workspaceId: 'qa-workspace', purpose: 'bulk', ready: false,
  createdAt: '2026-11-09T05:07:40Z', pausedAt: '2026-11-18T00:00:00Z',
  selection: { sourceIds: [sourceId], productIds: [productId], purpose: 'bulk' },
  agent: { state: 'idle', online: true, detail: '' },
  browserAgent: { state: 'login_required', online: false, detail: '素材存储盘可用空间不足 3GB', lastHeartbeatAt: '2026-11-09T13:00:41Z' },
  jobs: [{ id: 'qa-job', batchId, sourceId, productId, materialId: null, title: source.title,
    sourceUrl: source.sourceUrl, mode: 'browser', status: 'awaiting_rpa', attempts: 0, error: null }] });
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [], writes = [];
    let active = pausedBatch(), resumes = 0, creates = 0, activeReads = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (!['GET', 'OPTIONS'].includes(request.method())) writes.push(path);
      let data = { items: [], total: 0 };
      if (path === '/api/health') data = { status: 'ok', database: 'connected' };
      else if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
      else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' }, dataSources: { productSelectionSource: 'doubao_search' } };
      else if (path === '/api/v1/video-materials') data = { items: [source], total: 1, includeLegacyCatalogue: false };
      else if (path === '/api/v1/video-materials/selection-context') data = { products: [{ selectedId: productId, productId, externalId: 'qa-product', title: '测试商品', categoryPath: [] }] };
      else if (path === '/api/v1/video-downloads/active') { activeReads++; data = active; }
      else if (path === '/api/v1/video-downloads/history') data = [{ id: batchId, purpose: 'bulk', createdAt: active.createdAt, pausedAt: active.pausedAt, total: 1, succeeded: active.ready ? 1 : 0, failed: 0, active: 0 }];
      else if (path === '/api/v1/video-downloads/' + batchId + '/resume') {
        resumes++; active = { ...active, ready: true, pausedAt: null, jobs: active.jobs.map(job => ({ ...job, status: 'succeeded', materialId: 'reused-file', preparationMethod: 'workspace_existing' })) }; data = active;
      }
      else if (path === '/api/v1/video-downloads/' + batchId + '/acknowledge') data = { id: batchId };
      else if (path === '/api/v1/video-downloads' && request.method() === 'POST') {
        creates++; assert.deepEqual(request.postDataJSON().sourceIds, [sourceId]);
        data = { ...pausedBatch(), id: newBatchId, purpose: 'selection', pausedAt: null, jobs: pausedBatch().jobs.map(job => ({ ...job, batchId: newBatchId })) };
      }
      else if (path === '/api/v1/video-downloads/' + batchId) data = active;
      else if (path.includes('favorites')) data = [];
      else if (path.includes('workspaces')) data = [{ id: 'qa-workspace', name: '测试工作区' }];
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
    });
    const restored = async () => {
      const before = activeReads;
      await page.goto(origin + '/video-materials');
      await page.getByTestId('video.ingest.' + sourceId).waitFor();
      await page.waitForFunction(() => !document.querySelector('.route-loading'));
      await page.getByRole('button', { name: /^查看下载任务 [01]/ }).waitFor();
      assert.ok(activeReads > before);
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
    };
    const screenshot = async name => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL(name + '-' + viewport.width + '.png', output)), fullPage: true });
    };
    await restored();
    assert.deepEqual(writes, []);
    await screenshot('silent-restore');
    await page.getByRole('button', { name: '查看下载任务 0 / 1' }).click();
    const dialog = page.getByRole('dialog', { name: '原视频下载任务' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /已暂停，待确认/);
    assert.match(await dialog.innerText(), /上次暂停原因：素材存储盘可用空间不足 3GB/);
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(await page.getByRole('button', { name: '启动专用浏览器并继续' }).count(), 0);
    await screenshot('paused');
    const acknowledged = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/acknowledge'));
    await page.getByRole('button', { name: '继续本批任务' }).click();
    await page.getByText('复用本空间素材，可直接使用', { exact: false }).waitFor();
    await acknowledged;
    assert.equal(resumes, 1); assert.equal(creates, 0);
    await screenshot('reused');
    await restored();
    assert.equal(resumes, 1);
    active = pausedBatch();
    await restored();
    await page.getByTestId('video.select.' + sourceId).click();
    const confirm = page.getByTestId('video.confirm');
    assert.equal(await confirm.isEnabled(), true);
    assert.doesNotMatch(await confirm.innerText(), /查看素材准备进度/);
    await confirm.click();
    await page.getByRole('dialog', { name: '原视频下载任务' }).waitFor();
    assert.equal(creates, 1);
    assert.equal(writes.some(path => /upload|generation-tasks|analyze|browser-agent/.test(path)), false);
    assert.deepEqual(errors, []);
    await screenshot('new-batch');
    console.log('PASS download lifecycle UI ' + viewport.width + ': silent restore, historical warning, explicit reuse, paused batch does not block creation');
    await context.close();
  }
} finally { await browser.close(); }
