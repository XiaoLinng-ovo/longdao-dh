import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.ADAPTATION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/original-generation-clips/', import.meta.url);
await mkdir(output, { recursive: true });
const execution = { model: 'seedance-2.0', requestCount: 3, totalRequestedSeconds: 15,
  variants: [{ variantIndex: 1, targetDurationSeconds: 15, clips: [5, 5, 5].map(requestedDurationSeconds => ({ requestedDurationSeconds })) }] };
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      await context.grantPermissions(['local-network-access'], { origin });
      const page = await context.newPage(), errors = [], requests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.route('**/api/**', route => { requests.push(route.request().url()); return route.abort(); });
      const html = [
        '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div>',
        '<script type="module">',
        'import RefreshRuntime from "/@react-refresh";',
        'RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;',
        'await import("/src/styles.css");await import("/src/pages/content-fission/fission-batch.css");',
        'const {default:React}=await import("/node_modules/.vite/deps/react.js");const {default:ReactDOM}=await import("/node_modules/.vite/deps/react-dom_client.js");',
        'const {GenerationRequestSummary}=await import("/src/pages/content-fission/GenerationRequestSummary.tsx");',
        'ReactDOM.createRoot(document.getElementById("root")).render(React.createElement("div",{className:"batch-modal-backdrop"},React.createElement("section",{className:"batch-plan-dialog",role:"dialog"},React.createElement("h3",null,"确认批量视频生成"),React.createElement("ul",{"aria-label":"实际视频生成请求"},React.createElement(GenerationRequestSummary,{position:1,variant:0,execution:' + JSON.stringify(execution) + '})))));',
        '</script></body></html>',
      ].join('');
      await page.route('**/__qa/generation-clips', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(origin + '/__qa/generation-clips');
      const dialog = page.getByRole('dialog');
      await page.getByText('素材 1 · seedance-2.0 · 3 次生成 · 总请求时长 15 秒', { exact: false }).waitFor();
      await page.getByText('第 1 版：15 秒成片 · 5 + 5 + 5 秒').waitFor();
      await page.getByText('尚未取得网关报价，金额以服务商实际报价及账单为准。').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await page.locator('.batch-generation-request').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL(width + '.png', output)), fullPage: true });
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      assert.deepEqual(errors, []); assert.deepEqual(requests, []);
      console.log('PASS ' + width + 'px: legal clip summary, unknown quote, no overflow or business requests');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
