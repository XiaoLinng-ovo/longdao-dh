import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.FISSION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/reference-image-loading/', import.meta.url);
const fixture = fileURLToPath(new URL('./fixtures/reference-image-loading.tsx', import.meta.url)).replaceAll('\\', '/');
const image = await readFile(new URL('../artifacts/fission-pipeline-fixture.png', import.meta.url));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 }, reducedMotion: 'no-preference' });
    try {
      const page = await context.newPage(), errors = [];
      let complete, sends = 0;
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/content')) return route.fulfill({ contentType: 'image/png', body: image });
        if (path.endsWith('/messages')) {
          const input = route.request().postDataJSON();
          assert.ok(input.text.startsWith('本次目标是保留商品、去除真人'));
          assert.ok(input.text.includes('不要把衣服所在区域填成背景'));
          sends++;
          await new Promise(resolve => { complete = resolve; });
          return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: { code: 'REFERENCE_IMAGE_UPSTREAM_FAILED', message: '测试处理失败' } }) });
        }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { id: 'loading-test', messages: [] } }) });
      });
      await page.route('**/__reference-image-loading', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/' + fixture + '"></script></html>' }));
      await page.goto(origin + '/__reference-image-loading');
      await page.getByRole('button', { name: '去优化', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '图片优化', exact: true });
      assert.equal(await dialog.locator('.reference-person-warning').count(), 0);
      const rightAligned = await dialog.locator('footer').evaluate(footer => {
        const bounds = footer.getBoundingClientRect(), button = footer.querySelector('button').getBoundingClientRect();
        return Math.abs(bounds.right - button.right) < 1;
      });
      assert.ok(rightAligned, 'submit button must remain right-aligned without the reminder');
      assert.ok((await dialog.locator('textarea').inputValue()).includes('未明确指定某一件商品时，不擅自删除其中任何商品'));
      await dialog.getByRole('button', { name: '开始优化', exact: true }).click();
      const spinner = dialog.locator('.reference-optimizer-spinner');
      await spinner.waitFor();
      const motion = await spinner.evaluate(async element => {
        const animation = element.getAnimations()[0];
        if (!animation) return null;
        await animation.ready;
        const before = getComputedStyle(element).transform, time = Number(animation.currentTime);
        await new Promise(resolve => {
          function frame() { if (Number(animation.currentTime) >= time + 140) resolve(); else requestAnimationFrame(frame); }
          requestAnimationFrame(frame);
        });
        return { before, after: getComputedStyle(element).transform, state: animation.playState, iterations: animation.effect.getTiming().iterations };
      });
      assert.ok(motion, 'spinner must have a CSS animation');
      assert.notEqual(motion.before, motion.after, 'spinner must visibly rotate over time');
      assert.equal(motion.state, 'running');
      assert.equal(motion.iterations, Infinity);
      assert.equal(await dialog.getByRole('log').getAttribute('aria-busy'), 'true');
      assert.equal(await dialog.getByRole('button', { name: '开始优化', exact: true }).isDisabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL('loading-' + width + '.png', output)) });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await spinner.evaluate(element => getComputedStyle(element).animationName), 'none');
      assert.equal(await dialog.getByRole('status').innerText(), '正在处理…');
      assert.equal(sends, 1);
      complete();
      await dialog.getByRole('alert').waitFor();
      assert.equal(await spinner.count(), 0);
      assert.equal(await dialog.getByRole('log').getAttribute('aria-busy'), 'false');
      assert.equal(await dialog.getByRole('button', { name: '开始优化', exact: true }).isDisabled(), false);
      assert.deepEqual(errors, []);
      console.log('PASS reference image loading at ' + width + 'px: rotating, reduced-motion, failure cleanup');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
