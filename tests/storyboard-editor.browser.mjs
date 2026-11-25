import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.STORYBOARD_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/storyboard-editor/', import.meta.url);
await mkdir(output, { recursive: true });
const fixture = fileURLToPath(new URL('./fixtures/storyboard-editor.tsx', import.meta.url)).replaceAll('\\', '/');
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body class="app" style="display:block;height:auto;overflow:auto"><main id="root" style="width:100%;min-width:0;max-width:1000px;margin:auto;padding:16px"></main><script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
</script><script type="module" src="/@fs/${fixture}"></script></body></html>`;

const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    try {
      await context.grantPermissions(['local-network-access'], { origin });
      const page = await context.newPage(), errors = [], requests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.route('**/api/**', route => { requests.push(route.request().url()); return route.abort(); });
      await page.route('**/__qa/storyboard-editor', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(origin + '/__qa/storyboard-editor');
      try { await page.getByRole('tab', { name: /脚本 2.*2 处待调整/ }).waitFor(); }
      catch (error) { console.error({errors,body:await page.locator('body').innerText()});await page.screenshot({path:fileURLToPath(new URL(width+'-unexpected.png',output)),fullPage:true});throw error; }
      await page.getByLabel('分镜待调整内容').getByRole('button', { name: '查看问题' }).nth(1).click();
      const subtitle = page.getByLabel('字幕/花字', { exact: true });
      assert.equal(await subtitle.evaluate(el => el === document.activeElement), true);
      assert.equal(await subtitle.inputValue(), '字'.repeat(29));
      await page.getByText('30 / 25 字', { exact: true }).waitFor();
      await page.getByText('29 / 25 字', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '确认分镜', exact: true }).isDisabled(), true);
      await page.screenshot({ path: fileURLToPath(new URL(width + '-issues.png', output)), fullPage: true });

      await page.getByLabel('口播', { exact: true }).fill('轻巧杯身，出门随身携带');
      await subtitle.fill('轻巧便携');
      assert.equal(await page.getByLabel('分镜待调整内容').count(), 0);
      await page.getByRole('button', { name: '保存草稿', exact: true }).click();
      assert.equal(await subtitle.isDisabled(), true);
      const saving = page.getByRole('button', { name: '保存中…', exact: true });
      assert.equal(await saving.isDisabled(), true);
      const transform = await page.locator('.storyboard-saving-icon').evaluate(el => getComputedStyle(el).transform);
      await page.waitForFunction(previous => getComputedStyle(document.querySelector('.storyboard-saving-icon')).transform !== previous, transform);
      assert.equal(await page.evaluate(() => window.__qa.saves), 1);
      await page.evaluate(() => window.__qa.fail());
      await page.getByRole('alert').filter({ hasText: '该脚本已被其他页面更新' }).waitFor();
      assert.equal(await page.getByLabel('口播', { exact: true }).inputValue(), '轻巧杯身，出门随身携带');
      await page.getByRole('alert').scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL(width + '-failure.png', output)), fullPage: true });
      await page.getByRole('button', { name: '重试保存', exact: true }).click();
      await page.evaluate(() => window.__qa.succeed());
      await page.getByTestId('content.storyboard.edit-panel').waitFor({ state: 'hidden' });
      await page.getByText('已保存 · 待确认', { exact: true }).waitFor();
      await page.getByLabel('顶部提示').waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(await page.getByRole('button', { name: '确认分镜', exact: true }).isEnabled(), true);

      await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
      await page.getByLabel('口播', { exact: true }).fill('字'.repeat(30));
      await page.getByRole('button', { name: '保存草稿', exact: true }).click();
      await page.evaluate(() => window.__qa.succeed());
      await page.getByText('已保存 · 待调整', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('口播', { exact: true }).inputValue(), '字'.repeat(30));
      assert.equal(await page.getByRole('button', { name: '确认分镜', exact: true }).isDisabled(), true);
      await page.getByRole('button', { name: '结束编辑', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no page overflow');
      assert.equal(await page.locator('.storyboard-field-heading').evaluateAll(rows => rows.some(row => {
        const [label, count] = [...row.children].map(el => el.getBoundingClientRect());
        return label.right > count.left + 1 && label.bottom > count.top && count.bottom > label.top;
      })), false, 'field labels and counters do not overlap');
      assert.equal(await page.locator('.storyboard-actions button').evaluateAll(buttons => buttons.some(button => button.scrollWidth > button.clientWidth + 1)), false, 'button text fits');
      await page.getByRole('button', { name: '结束编辑', exact: true }).click();
      await page.screenshot({ path: fileURLToPath(new URL(width + '-saved-draft.png', output)), fullPage: true });
      assert.deepEqual(await page.evaluate(() => ({ generated: window.__qa.generated, confirmed: window.__qa.confirmed })), { generated: 0, confirmed: 0 });
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      assert.deepEqual(errors, []);assert.deepEqual(requests, []);
      console.log('PASS ' + width + 'px: live independent counters, issue focus, animated waiting, failure retention/retry, invalid draft saved, transient toast, no overflow or paid requests');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
