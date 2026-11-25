import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// Intercept API traffic so recovery checks never create real sessions or paid tasks.
const origin = process.env.RECREATION_UI_URL ?? 'http://127.0.0.1:4173';
const output = process.env.RECREATION_REPORT_DIR
  ? new URL('browser-session/', pathToFileURL(process.env.RECREATION_REPORT_DIR + '/'))
  : new URL('../artifacts/recreation-session/', import.meta.url);
await mkdir(output, { recursive: true });
const sessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const brief = { name: '复刻素材', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [], sourceVideoIds: [] };
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    for (const failure of ['none', 'create', 'load']) {
      const context = await browser.newContext({ viewport });
      try {
        const page = await context.newPage();
        const errors = [];
        let creates = 0, reads = 0;
        let allowRecovery = false;
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/api/**', async route => {
          const request = route.request(), path = new URL(request.url()).pathname;
          let data = { items: [], total: 0 }, status = 200, error = null;
          if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
          else if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
          else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
          else if (path === '/api/v1/recreation-sessions' && request.method() === 'POST') {
            creates++;
            assert.equal(request.headers()['content-type'], 'application/json');
            assert.equal(request.postData(), '{}');
            if (failure === 'create' && !allowRecovery) { status = 503; error = { code: 'TEST_UNAVAILABLE', message: '模拟会话创建失败' }; }
            else data = { id: sessionId, ...brief };
          } else if (path === '/api/v1/recreation-sessions/' + sessionId) {
            reads++;
            if (failure === 'load' && !allowRecovery) { status = 503; error = { code: 'TEST_UNAVAILABLE', message: '模拟资料读取失败' }; }
            else data = brief;
          } else if (path === '/api/v1/video-downloads/active') data = null;
          else if (path.includes('workspaces')) data = [{ id: 'qa-workspace', name: '测试工作区' }];
          await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ data: error ? null : data, error }) });
        });
        await page.goto(origin + '/recreation');
        const upload = page.getByLabel('上传复刻参考图', { exact: true });
        await upload.waitFor({ state: 'attached' });
        if (failure !== 'none') {
          await page.getByRole('alert').filter({ hasText: '模拟' }).waitFor();
          assert.equal(await upload.isDisabled(), true);
          allowRecovery = true;
          await page.getByRole('button', { name: '重试', exact: true }).click();
        }
        await page.waitForURL('**/recreation/sessions/' + sessionId);
        await page.waitForFunction(() => !document.querySelector('input[aria-label="上传复刻参考图"]')?.disabled);
        assert.equal(await upload.isEnabled(), true);
        assert.equal(creates, failure === 'create' ? 2 : 1);
        assert.equal(await page.getByText('INTERNAL_ERROR', { exact: true }).count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.deepEqual(errors, []);
        await page.screenshot({ path: fileURLToPath(new URL(failure + '-' + viewport.width + '.png', output)), fullPage: true });
        console.log('PASS recreation ' + viewport.width + ' ' + failure + ': JSON create, enabled upload, correct retry count, no overflow');
      } finally { await context.close(); }
    }
  }
} finally { await browser.close(); }
