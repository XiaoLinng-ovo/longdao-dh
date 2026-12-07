import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Production component in an isolated Vite harness: no login, API mutation or paid generation.
const origin = process.env.ADAPTATION_UI_URL ?? 'http://127.0.0.1:5173';
const output = new URL('../.local/qa/reference-adaptation/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => route.abort('blockedbyclient'));
    await page.route('**/__qa/reference-adaptation', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root" class="creative-workspace" style="max-width:1100px;margin:auto;padding:16px"></main>
<script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
await import('/src/styles.css');
await import('/src/pages/content-fission/fission-batch.css');
const {default:React}=await import('/node_modules/.vite/deps/react.js');
const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');
const {FissionTasks}=await import('/src/pages/content-fission/FissionTasks.tsx');
const referenceAdaptation={version:1,evidence:{status:'partial',limitations:['参考动作仅由离散采样支持，未观察部分保持未知']},mechanisms:[{id:'m1',function:'先局部后整体的揭示关系'}],selected:{angle:'从杯盖局部揭示完整杯身',whyItFitsProduct:'用目标商品的杯盖结构承接参考片的信息递进，不照搬原片人物或口播',mappings:[{mechanismId:'m1',decision:'replace',reason:'替换为已确认的目标商品结构',expression:'杯盖局部特写后揭示完整杯身'}]},review:{checks:[{dimension:'progression',passed:false,reason:'整体揭示处还可以留出更明确的停顿'}]}};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(FissionTasks,{aiOriginal:true,operatorMode:true,storyboard:true,targetCount:1,onCountChange:()=>{},onStoryboard:()=>{},onStoryboardSave:async value=>{window.saved=value;},onStoryboardConfirm:()=>{},storyboardDetail:{title:'杯盖悬念',creativeConcept:'先展示局部，以完整杯身作为揭示',referenceAdaptation,shots:[{durationSeconds:8,visual:'展示目标杯盖，再揭示完整杯身',voiceover:'先看这里，再看完整杯身',sellingPoint:'带杯盖',factIds:[1]}]}}));
</script></body></html>` }));
    await page.goto(origin + '/__qa/reference-adaptation');
    const details = page.getByLabel('参考适配结果', { exact: true });
    await details.locator('summary').click();
    await details.getByText('从杯盖局部揭示完整杯身', { exact: false }).waitFor();
    assert.ok((await details.innerText()).includes('部分证据'));
    await page.screenshot({ path: fileURLToPath(new URL('desktop-' + width + '.png', output)), fullPage: true });
    const overflow = await details.evaluate(element => element.scrollWidth > element.clientWidth + 1);
    assert.equal(overflow, false, 'reference summary must fit at width ' + width);
    await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
    assert.equal(await details.count(), 0);
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await page.waitForFunction(() => !!window.saved);
    assert.equal(await page.evaluate(() => window.saved.referenceAdaptation.selected.angle), '从杯盖局部揭示完整杯身');
    assert.deepEqual(errors, []);
    console.log('PASS reference adaptation desktop/mobile render and edit round trip:', width);
    await page.close();
  }
} finally { await browser.close(); }
