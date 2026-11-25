import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.FISSION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/fission-batch-controls/', import.meta.url);
await mkdir(output, { recursive: true });
const image = await readFile(new URL('../artifacts/fission-pipeline-fixture.png', import.meta.url));
const batchId = 'cccccccc-cccc-4ccc-bccc-cccccccccccc';
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 } });
    try {
      const page = await context.newPage();
      const errors = [], writes = [];
      let phase = 'waiting';
      const items = [0, 1].map(index => ({
        id: 'item' + index, sourceVideoId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbb' + index, productId: 'product' + index,
        position: index, count: 1, revision: 1, draft: {}, state: 'pending', completed: 0,
        readiness: '', storyboardToken: null, storyboardConfirmed: false,
        source: { title: '日常水杯细节展示参考素材 ' + (index + 1), productName: '日常水杯', available: true }, tasks: [],
      }));
      const batch = { id: batchId, title: '水杯仿写创作', paused: false, stopped: false, status: 'waiting', planned: 2, completed: 0, items };
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
        if (!['GET', 'OPTIONS'].includes(method)) writes.push(path);
        if (path === '/api/fixture.png' || path.endsWith('/cover')) return route.fulfill({ contentType: 'image/png', body: image });
        let data = { items: [], total: 0 };
        if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
        else if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (path === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '测试工作区' }];
        else if (path === '/api/v1/fission-batches/' + batchId) data = batch;
        else if (path.endsWith('/control')) {
          const { action } = request.postDataJSON();
          batch.paused = action === 'pause'; batch.stopped = action === 'stop'; data = batch;
        } else if (path.endsWith('/plan')) {
          const { stage, itemIds } = request.postDataJSON();
          assert.deepEqual(itemIds, ['item0', 'item1']);
          data = { operationId: 'qa-plan', stage, total: 0, durationSeconds: 5, maxCredits: 10, available: 100, committed: false,
            specs: itemIds.map(itemId => ({ itemId, stage: 'storyboard', variant: 0 })), skipped: [] };
        } else if (path === '/api/v1/video-materials/selection-context') data = { products: items.map(item => ({ selectedId: item.productId, productId: item.productId, externalId: item.productId, title: '日常水杯', categoryPath: [] })) };
        else if (items.some(item => path === '/api/v1/video-materials/' + item.sourceVideoId)) data = {
          id: path.split('/').at(-1), productId: items.find(item => path.endsWith(item.sourceVideoId)).productId,
          title: '水杯参考视频', creatorName: '测试达人', platform: '本地上传', assetId: 'qa-asset', durationSeconds: 5, coverUrl: origin + '/api/fixture.png', metadata: { mediaValidated: true },
        };
        else if (path.startsWith('/api/v1/fission-pipeline/products/')) data = { name: '日常水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['qa-image'], hasMainImage: true, revision: 1 };
        else if (path.endsWith('/video-config')) data = { configId: 'platform:video_generation', model: 'qa-model', connections: [], size: '720x1280', durationSeconds: 5, canEdit: false, canEditParameters: true };
        else if (path === '/api/v1/video-downloads/active') data = null;
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
      });
      const checkWidth = async () => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, phase + ' overflow at ' + width);
        for (const button of await page.locator('.batch-heading button').all()) {
          const bounds = await button.boundingBox();
          assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, 'heading action clipped at ' + width);
        }
      };
      await page.goto(origin + '/content-fission/batches/' + batchId);
      await page.getByRole('heading', { name: '水杯仿写创作', exact: true }).waitFor();
      await page.getByRole('heading', { name: '水杯参考视频', exact: true }).waitFor();
      await page.waitForFunction(() => { const img = document.querySelector('.creative-reference-media img'); return img?.complete && img.naturalWidth > 0; });
      const trigger = page.getByRole('button', { name: '批量操作', exact: true });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.getByRole('button', { name: '确认批量生成', exact: true }).count(), 0);
      assert.equal(await page.getByRole('region', { name: '任务进度', exact: true }).count(), 0);
      await trigger.click();
      const panel = page.getByRole('group', { name: '所选素材批量操作', exact: true });
      await panel.waitFor();await checkWidth();
      const bounds = await panel.boundingBox();assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      await page.screenshot({ path: fileURLToPath(new URL('menu-' + width + '.png', output)), fullPage: true });
      await page.keyboard.press('Escape');assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      await trigger.click();await page.getByRole('heading', { name: '水杯仿写创作', exact: true }).click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      await trigger.click();await page.getByRole('button', { name: '生成所选仿写脚本', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '确认仿写脚本创作', exact: true });
      await dialog.waitFor();assert.ok((await dialog.innerText()).includes('最多预占算力'));
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
      phase = 'running';
      items[0].tasks = [{ id: 'qa-running', stage: 'transcript', variant: 0, status: 'running', progress: 30 }];
      items[0].state = 'analyzing';
      await page.reload();
      const progress = page.getByRole('region', { name: '任务进度', exact: true });
      await progress.waitFor();
      await progress.getByRole('button', { name: '暂停后续', exact: true }).click();
      await progress.getByRole('button', { name: '恢复派发', exact: true }).waitFor();
      await checkWidth();await progress.screenshot({ path: fileURLToPath(new URL('paused-' + width + '.png', output)) });
      await progress.getByRole('button', { name: '恢复派发', exact: true }).click();
      await progress.getByRole('button', { name: '暂停后续', exact: true }).waitFor();
      phase = 'failed';
      items[0].tasks = [{ id: 'qa-failed', stage: 'transcript', variant: 0, status: 'failed', progress: 0, error: '测试任务失败' }];
      items[0].state = 'failed';
      await page.reload();await progress.getByRole('button', { name: '重试所选失败项', exact: true }).waitFor();
      assert.equal(await progress.getByRole('button', { name: '暂停后续', exact: true }).count(), 0);
      assert.equal(await progress.getByRole('button', { name: '停止后续', exact: true }).count(), 0);
      await checkWidth();await progress.screenshot({ path: fileURLToPath(new URL('failed-' + width + '.png', output)) });
      assert.ok(writes.every(path => path.endsWith('/plan') || path.endsWith('/control') || path === '/api/v1/resource-center/asset-status' || path === '/api/v1/video-materials/selection-context'), 'unexpected write: ' + writes.join(', '));
      assert.deepEqual(errors, []);
      console.log('PASS ' + width + ': collapsed actions, menu bounds, keyboard/outside dismissal, quote confirmation, focus restore, conditional task controls, no overflow or paid submissions');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
