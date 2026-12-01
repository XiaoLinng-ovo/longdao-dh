import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.PROMPT_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../.local/prompt-management/', import.meta.url);
await mkdir(output, { recursive: true });
const template = { id: 'prompt-fixture', workspaceId: 'qa-workspace', name: '商品卖点口播', kind: 'product-video', status: 'active', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
const version = { id: 'version-fixture', templateId: template.id, version: 1, systemPrompt: '保留商品事实，不编造功效。', userPrompt: '为 {{productName}} 编写口语化脚本。', variables: [{ name: 'productName', required: true }], changelog: '初始版本', createdAt: template.createdAt };
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    try {
      const page = await context.newPage();
      const errors = [], writes = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        let data = { items: [], total: 0 };
        if (request.method() !== 'GET') {
          writes.push(path);
          await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ data: null, error: { code: 'FIXTURE_WRITE_BLOCKED' } }) });
          return;
        }
        if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', displayName: '测试运营', email: 'qa@example.invalid' };
        else if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (path === '/api/v1/settings/public') data = { general: { platformName: '智能带货平台', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (path === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '测试工作区' }];
        else if (path === '/api/v1/prompts') data = { items: [{ ...template, latestVersion: version }] };
        else if (path === '/api/v1/prompts/' + template.id) data = { ...template, versions: [version] };
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
      });
      await page.goto(origin + '/prompts');
      await page.getByRole('textbox', { name: '提示词内容' }).waitFor();
      await page.getByRole('textbox', { name: '提示词内容' }).evaluate(element => element.blur());
      assert.equal(await page.locator('.prompt-advanced').getAttribute('open'), null);
      assert.equal(await page.getByRole('button', { name: '创建模板' }).count(), 0);
      const layout = await page.locator('.prompt-workspace > section').evaluateAll(elements => elements.map(element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width }; }));
      if (width === 1440) assert.ok(layout[1].x > layout[0].x + layout[0].width);
      else assert.ok(layout[1].y > layout[0].y);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: fileURLToPath(new URL('editor-' + width + '.png', output)), fullPage: true });
      await page.getByRole('button', { name: '版本记录', exact: true }).click();
      assert.equal(await page.getByLabel('版本记录', { exact: true }).count(), 1);
      await page.getByRole('button', { name: '新建模板', exact: true }).click();
      assert.equal(await page.getByRole('textbox', { name: '提示词内容' }).count(), 1);
      await page.getByRole('textbox', { name: '模板名称' }).fill('测试新模板');
      await page.screenshot({ path: fileURLToPath(new URL('create-' + width + '.png', output)), fullPage: true });
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log(JSON.stringify({ width, status: 'passed', layout, apiWrites: writes.length }));
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
