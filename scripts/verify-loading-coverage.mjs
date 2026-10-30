// UI-only responses exercise the published application without touching business tasks.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.LOADING_VERIFY_ORIGIN || 'http://127.0.0.1:4273';
const output = new URL('../artifacts/loading-coverage-20261030/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const product = '33333333-3333-4333-8333-333333333333';
const sources = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const results = [];
const envelope = data => ({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });

async function check(stage, mobile = false) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const batch = { id: '44444444-4444-4444-8444-444444444444', status: 'waiting', paused: false, stopped: false, planned: 2, completed: 0,
    items: sources.map((id, index) => ({ id: 'item-' + index, sourceVideoId: id, productId: product, position: index, count: 1, revision: 1,
      draft: { frameIndex: 0, analysisByFrame: {}, renderMode: 'ai-original' }, state: 'pending', completed: 0, readiness: '',
      storyboardToken: null, storyboardConfirmed: false, source: { title: '水杯使用场景 ' + (index + 1), productName: '测试水杯', available: true, creatorName: '测试素材', platform: '抖音' }, tasks: [] })) };
  let planRoute, commitRoute;
  await page.addInitScript(({ product, sources }) => localStorage.setItem('longdao.workflow.v1', JSON.stringify({ version: 1,
    selectedProductIds: [product], selectedVideoIds: sources, currentStep: 'fission', approved: false, count: 1, campaigns: [], filters: {},
    fission: { frameIndex: 0, analysisByFrame: {}, storyboard: false, results: [], advancedOpen: false } })), { product, sources });
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    let data = [];
    if (pathname.endsWith('/plan')) { planRoute = route; return; }
    if (pathname.endsWith('/commit')) { commitRoute = route; return; }
    if (pathname === '/api/health') data = { status: 'ok', database: 'connected', service: 'ui-verification' };
    else if (pathname === '/api/auth/me') data = { id: 'ui-verification', email: 'ui@test.invalid', displayName: '界面验证', role: 'brand_operator', workspaceId: 'fixture' };
    else if (pathname.endsWith('/settings/public')) data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY', refreshIntervalMinutes: 30 }, dataSources: { productSelectionSource: 'doubao_search', thirdPartyEnabled: false } };
    else if (pathname.endsWith('/billing')) data = { freeGeneration: true, balances: [], orders: [], reservations: [], products: [], rates: [], ledger: [], account: null };
    else if (pathname.includes('/fission-batches/')) data = batch;
    else if (pathname.endsWith('/fission-batches')) data = batch;
    else if (pathname.endsWith('/selection-context')) data = { products: [{ selectedId: product, productId: product, title: '测试水杯', categoryPath: [], allowTitleMatch: true }] };
    else if (pathname === '/api/v1/video-materials') data = { items: [], total: 0, pageInfo: { hasNextPage: false } };
    else if (pathname.startsWith('/api/v1/video-materials/')) {
      const id = pathname.split('/').at(-1);
      data = { id, productId: product, assetId: id, title: '水杯使用场景', creatorName: '测试素材', platform: '抖音', durationSeconds: 5, metadata: { mediaValidated: true } };
    }
    else if (pathname.endsWith('/video-config')) data = { configId: 'fixture', model: 'fixture-model', size: '720x1280', durationSeconds: 5, allowedDurations: [5], canEdit: false, connections: [] };
    else if (pathname.startsWith('/api/v1/fission-pipeline/products/')) data = { name: '测试水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: [], revision: 'fixture' };
    else if (pathname.endsWith('/config')) data = { configId: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture', connections: [], canEdit: false, platformManaged: true };
    else if (pathname.endsWith('/speech-status')) data = { ready: true, models: [], voices: [] };
    await route.fulfill(envelope(data));
  });
  try {
    await page.goto(origin + '/content-fission');
    await page.getByRole('button', { name: '批量分析', exact: true }).waitFor();
    const button = stage === 'prepare' ? '批量分析' : stage === 'storyboard' ? '生成所选分镜' : '确认批量生成';
    await page.getByRole('button', { name: button, exact: true }).click();
    const preparing = page.getByRole('progressbar', { name: stage === 'prepare' ? '正在核对分析素材进度' : stage === 'storyboard' ? '正在准备分镜任务进度' : '正在核对视频生成计划进度' });
    await preparing.waitFor();
    assert.equal(await preparing.getAttribute('aria-valuenow'), null);
    await preparing.scrollIntoViewIfNeeded();
    await page.screenshot({ path: fileURLToPath(new URL(stage + (mobile ? '-mobile' : '-desktop') + '-preparing.png', output)) });
    assert.ok(planRoute);
    await planRoute.fulfill(envelope({ operationId: 'fixture-operation', stage, total: 2, durationSeconds: 5, maxCredits: 0, available: null, committed: false,
      specs: batch.items.map(item => ({ itemId: item.id, stage, variant: 1 })), skipped: [] }));
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '确认并开始', exact: true }).click();
    const submitting = dialog.getByRole('progressbar', { name: '正在提交并启动批次任务进度' });
    await submitting.waitFor();
    assert.equal(await submitting.getAttribute('aria-valuenow'), null);
    await page.screenshot({ path: fileURLToPath(new URL(stage + (mobile ? '-mobile' : '-desktop') + '-confirming.png', output)) });
    for (const [index, item] of batch.items.entries()) {
      item.state = stage === 'generate' ? 'generating' : stage === 'storyboard' ? 'storyboarding' : 'analyzing';
      item.tasks = [{ id: 'task-' + index, stage: stage === 'prepare' ? 'analysis' : stage, variant: 1, status: index ? 'queued' : 'running', progress: 0,
        progressInfo: stage === 'generate' ? { kind: 'units', stage: '镜头生成', completed: 1, total: 3, unit: '个' } : { kind: 'indeterminate', stage: '等待模型返回结果' } }];
      if (stage === 'prepare') item.tasks.push({ id: 'speech-' + index, stage: 'transcript', variant: 0, status: 'queued', progress: 0 });
    }
    assert.ok(commitRoute);
    await commitRoute.fulfill(envelope(batch));
    await dialog.waitFor({ state: 'hidden' });
    const activity = page.getByTestId('content.stage.' + (stage === 'prepare' ? 'analysis' : stage));
    await activity.waitFor();
    await activity.scrollIntoViewIfNeeded();
    const runner = activity.locator('.loading-phone');
    assert.equal(await runner.count(), 1);
    const duration = await runner.evaluate(el => getComputedStyle(el).animationDuration);
    const transition = await activity.locator('.loading-progress-fill').evaluate(el => getComputedStyle(el).transitionDuration);
    assert.equal(duration, '1.2s'); assert.equal(transition, '1s');
    assert.equal(await page.locator('.action-progress-phone, .preview-spinner').count(), 0);
    await page.screenshot({ path: fileURLToPath(new URL(stage + (mobile ? '-mobile' : '-desktop') + '-running.png', output)) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    results.push({ stage, viewport: mobile ? 'mobile' : 'desktop', animation: duration, transition, passed: true });
  } finally { await context.close(); }
}
try {
  for (const mobile of [false, true]) for (const stage of ['prepare', 'storyboard', 'generate']) await check(stage, mobile);
  await writeFile(new URL('results.json', output), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await browser.close(); }

