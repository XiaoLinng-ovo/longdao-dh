import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.FISSION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/reference-image-switch/', import.meta.url);
const fixture = fileURLToPath(new URL('./fixtures/reference-image-switch.tsx', import.meta.url)).replaceAll('\\', '/');
const image = await readFile(new URL('../artifacts/fission-pipeline-fixture.png', import.meta.url));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 } });
    try {
      const page = await context.newPage(), errors = [], writes = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        if (request.method() !== 'GET') writes.push(path);
        if (path.endsWith('/content')) return route.fulfill({ contentType: 'image/png', body: image });
        let data = { id: 'switch-test', messages: [] };
        if (path.endsWith('/main-image/reference')) data = { assetId: 'main', sourceVersion: 'a'.repeat(64) };
        if (path.endsWith('/messages')) {
          assert.equal(request.postDataJSON().imageAssetId, 'main');
          data = { id: 'switch-test', messages: [
            { id: 'u', role: 'user', text: '处理图片', imageAssetId: 'main' },
            { id: 'a', role: 'assistant', text: '检查结果', imageAssetId: 'edited' },
          ] };
        }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });
      });
      await page.route('**/__reference-image-switch', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/' + fixture + '"></script></html>' }));
      await page.goto(origin + '/__reference-image-switch');
      await page.getByRole('button', { name: '去优化', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '图片优化', exact: true });
      await dialog.getByLabel('本次处理图片').selectOption('main');
      await dialog.getByRole('button', { name: '开始优化', exact: true }).click();
      await dialog.getByRole('button', { name: '用作参考图', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="active-references"]').textContent === 'edited');
      const requestsBeforeSwitch = writes.length;
      await dialog.getByLabel('本次处理图片').selectOption('main');
      assert.equal(await page.getByTestId('active-references').textContent(), 'edited');
      await dialog.getByRole('button', { name: '设为当前参考图', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="active-references"]').textContent === 'main');
      assert.equal(await dialog.getByRole('button', { name: '当前参考图', exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: '关闭图片优化' }).click();
      await page.getByRole('button', { name: '去优化', exact: true }).click();
      await dialog.getByLabel('本次处理图片').selectOption('edited');
      await dialog.getByRole('button', { name: '设为当前参考图', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="active-references"]').textContent === 'edited');
      assert.equal(writes.length, requestsBeforeSwitch, 'switching must not issue any upload or paid edit');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await dialog.evaluate(element => element.getBoundingClientRect().right > innerWidth + 1), false);
      await dialog.getByRole('button', { name: '当前参考图', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL('switch-' + width + '.png', output)) });
      assert.deepEqual(errors, []);
      console.log('PASS reference switch at ' + width + 'px: original/output round trip, reopen, no duplicate or paid edit');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
