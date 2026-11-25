import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.ADAPTATION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../artifacts/original-adaptation/', import.meta.url);
await mkdir(output, { recursive: true });
const summary = { version: 1, status: 'current',
  coverage: { mode: 'no-audio', description: '素材没有音轨，仅参考抽样画面与结构，不代表识别出静音画面中的口播。' },
  methods: [{ key: 'demonstration', label: '展示方法', available: true }],
  replacements: [{ label: '事实', description: '新主张只允许引用主体已确认事实；原片卖点不作为本次事实依据。' }],
  variants: [{ index: 1, sourceDurationSeconds: 38, targetDurationSeconds: 5, coreFacts: ['容量500ml，白色杯身'],
    retainedMethods: [{ key: 'demonstration', label: '展示方法' }],
    omittedMethods: [{ key: 'conversion', label: '行动引导', reason: '目标时长有限' }] },
    { index: 2, sourceDurationSeconds: null, targetDurationSeconds: 5, coreFacts: ['白色杯身'],
      retainedMethods: [{ key: 'pacing', label: '叙事节奏' }], omittedMethods: [] }],
};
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
      await page.route('**/__qa/content-adaptation', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><main id="root" class="creative-workspace" style="max-width:1000px;margin:auto;padding:16px"></main>
<script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
await import('/src/styles.css');
await import('/src/pages/content-fission/fission-batch.css');
const {default:React}=await import('/node_modules/.vite/deps/react.js');
const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');
const {AdaptationSummary}=await import('/src/pages/content-fission/AdaptationSummary.tsx');
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(AdaptationSummary,{
 summary:${JSON.stringify(summary)},needsReview:false,stale:false,onReviewFacts:()=>{document.documentElement.dataset.review='opened';}
}));
</script></body></html>` }));
      await page.goto(origin + '/__qa/content-adaptation');
      const details = page.locator('details.creative-adaptation');
      await details.waitFor();
      assert.equal(await details.evaluate(el => el.open), false, 'choices stay collapsed initially');
      await page.screenshot({ path: fileURLToPath(new URL(width + '-closed.png', output)) });
      await details.locator('summary').click();
      await page.getByText('第 1 版 · 38 秒参考 → 5 秒成片').waitFor({ state: 'visible' });
      await page.getByText('第 2 版 · 参考时长未知 → 5 秒成片').waitFor({ state: 'visible' });
      await page.getByText('行动引导：目标时长有限').waitFor({ state: 'visible' });
      assert.equal(await page.getByText('镜头生成计划').count(), 0);
      assert.equal(await page.getByText('严格首尾帧：接口能力未确认').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await details.locator('dl > div').evaluateAll(rows => rows.some(row => {
        const [label, value] = [...row.children].map(el => el.getBoundingClientRect());
        return label.right > value.left + 1 && label.bottom > value.top && value.bottom > label.top;
      })), false, 'labels and content must not overlap');
      await page.screenshot({ path: fileURLToPath(new URL(width + '-open.png', output)), fullPage: true });
      await page.getByRole('button', { name: '核对主体资料' }).click();
      assert.equal(await page.locator('html').getAttribute('data-review'), 'opened');
      await details.locator('summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await details.evaluate(el => el.open), false);
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      assert.deepEqual(errors, []); assert.deepEqual(requests, []);
      console.log('PASS ' + width + 'px: collapsed choices, actual versions, unknown duration, review, keyboard, no overflow/overlap or generation');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
