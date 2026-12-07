import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Isolated production UI; all saves and generation commands are local test callbacks.
const origin = process.env.FISSION_UI_URL ?? 'http://127.0.0.1:5173';
const source = await (await fetch(origin + '/src/pages/content-fission/FissionCreativeWorkspace.tsx')).text();
const version = source.match(/react\.js\?v=([^"']+)/)?.[1];
assert.ok(version);
const output = new URL('../.local/qa/fission-required-facts/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--disable-features=LocalNetworkAccessChecks'] });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => route.abort('blockedbyclient'));
    await page.route('**/__qa/required-facts', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root" style="max-width:1100px;margin:auto;padding:16px"></main>
<script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
await import('/src/styles.css');
await import('/src/pages/content-fission/fission-batch.css');
const {default:React}=await import('/node_modules/.vite/deps/react.js?v=${version}');
const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js?v=${version}');
const {QueryClient,QueryClientProvider}=await import('/node_modules/.vite/deps/@tanstack_react-query.js?v=${version}');
const {originalFissionApi}=await import('/src/services/fission-pipeline-api.ts');
originalFissionApi.request=async path=>path.endsWith('video-config')?{configId:'fixture',model:'fixture',durationSeconds:20,size:'720x1280',connections:[],canEdit:false}:{name:'日抛袜',appearance:'与参考图一致',facts:['独立包装'],imageAssetIds:[],hasMainImage:true,revision:'fixture'};
const {defaultPersistedWorkflow}=await import('/src/app/types.ts');
const {FissionCreativeWorkspace}=await import('/src/pages/content-fission/FissionCreativeWorkspace.tsx');
window.creations=0;window.messages=[];window.dirty=false;
function Harness(){const [item,setItem]=React.useState({id:'fixture',sourceVideoId:'fixture',productId:'fixture',position:0,count:1,revision:1,draft:{...defaultPersistedWorkflow.fission},tasks:[],storyboardConfirmed:false,state:'pending',completed:0,readiness:'',storyboardToken:null});return React.createElement(FissionCreativeWorkspace,{item,sourceLoading:false,sourceError:'',busy:false,onDirtyChange:value=>{window.dirty=value;},onDraftChange:patch=>{window.saved=patch;setItem(old=>({...old,draft:{...old.draft,...patch}}));},onProductSaved:()=>{},onCreate:()=>{window.creations++;},onGenerate:()=>{throw Error('unexpected video call');},onConfirm:()=>{},onCountChange:()=>{},notify:message=>{window.messages.push(message);}});}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:new QueryClient({defaultOptions:{queries:{retry:false}}})},React.createElement(Harness)));
</script></body></html>` }));
    await page.goto(origin + '/__qa/required-facts');
    const create = page.getByTestId('content.storyboard.generate');
    await page.getByRole('button', { name: '重新确认商品资料', exact: true }).waitFor();
    const input = page.getByRole('textbox', { name: '新增必写卖点' });
    const facts = ['1. 独立包装，开袋直接穿', '2. 软糯细织面料，带透气网眼结构', '3. C 字型立体后跟，贴合脚跟'];
    await input.fill(facts.join('\n'));
    await create.click();
    assert.equal(await page.evaluate(() => window.creations), 0);
    assert.equal(await input.evaluate(element => element === document.activeElement), true);
    assert.equal(await page.evaluate(() => window.dirty), true);
    await page.screenshot({ path: fileURLToPath(new URL('pending-' + width + '.png', output)), fullPage: true });
    await page.getByRole('button', { name: '添加卖点', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.saved.requiredFacts), facts);
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.evaluate(() => window.dirty), false);
    await create.click();
    assert.equal(await page.evaluate(() => window.creations), 1);
    assert.equal(await page.locator('.creative-required-facts').evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
    await page.screenshot({ path: fileURLToPath(new URL('saved-' + width + '.png', output)), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('PASS pending facts guard, multiline submission and layout:', width);
    await page.close();
  }
} finally { await browser.close(); }
