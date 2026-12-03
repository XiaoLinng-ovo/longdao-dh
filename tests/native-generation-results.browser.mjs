import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.STORYBOARD_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/native-generation-results/', import.meta.url);
await mkdir(output, { recursive: true });
const preview = fileURLToPath(new URL('fixture-preview.mp4', output));
execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', preview], { windowsHide: true, timeout: 30000 });
const media = await readFile(preview);
const fixture = fileURLToPath(new URL('./fixtures/native-generation-results.tsx', import.meta.url)).replaceAll('\\', '/');
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;height:auto;overflow:auto"><main id="root" style="width:100%;min-width:0;max-width:1000px;margin:auto;padding:16px"></main><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/' + fixture + '"></script></body></html>';
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    try {
      await context.grantPermissions(['local-network-access'], { origin });
      const page = await context.newPage(), errors = [], requests = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', route => { requests.push(route.request().url()); return route.abort(); });
      await page.route('**/__qa/native-preview.mp4', route => route.fulfill({ contentType: 'video/mp4', body: media }));
      await page.route('**/__qa/native-generation-results', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(origin + '/__qa/native-generation-results');
      const basis = page.locator('.generation-basis').first();
      await page.getByText('目标 15 秒 · 实际 15.648 秒',{exact:true}).first().waitFor();
      await basis.waitFor(); assert.equal(await basis.evaluate(el => el.open), false);
      await basis.locator('summary').focus(); await page.keyboard.press('Enter');
      assert.equal(await basis.evaluate(el => el.open), true);
      await basis.getByText('模型原生音频', { exact: true }).waitFor();
      await basis.getByText('第 7 版', { exact: true }).waitFor();
      await basis.getByText('原声转写与确认口播一致', { exact: true }).waitFor();
      await basis.getByText('尚未自动核验', { exact: true }).waitFor();
      await page.locator('.generation-basis').nth(1).locator('summary').click();
      await page.getByText('独立配音', { exact: true }).waitFor();
      await page.getByText('视频已完成，内容检查有提示',{exact:true}).waitFor();
      const warning=page.locator('.generation-basis').nth(2);
      await warning.locator('summary').click();
      await warning.getByText('存在识别差异或检查不可用，原声已保留',{exact:true}).waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('video')].every(video => video.readyState >= 2 && video.videoWidth > 0));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no page overflow');
      assert.equal(await basis.locator('dt,dd').evaluateAll(elements => elements.some(el => el.scrollWidth > el.clientWidth + 1)), false, 'provenance text fits');
      assert.equal(await page.locator('button').evaluateAll(elements => elements.some(el => el.scrollWidth > el.clientWidth + 1)), false, 'button text fits');
      await page.screenshot({ path: fileURLToPath(new URL(width + '-results.png', output)), fullPage: true });
      assert.equal(await page.locator('vite-error-overlay').count(), 0); assert.deepEqual(errors, []); assert.deepEqual(requests, []);
      console.log('PASS ' + width + 'px: native/legacy provenance, keyboard disclosure, loaded media, no overflow or paid API requests');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }

