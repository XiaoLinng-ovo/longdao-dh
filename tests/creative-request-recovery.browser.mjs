import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Render the production task page with isolated requests; never authorize a real paid call.
const origin=process.env.CREATIVE_RECOVERY_UI_URL??'http://127.0.0.1:5173';
const source=await (await fetch(origin+'/src/pages/generation-tasks/GenerationTasksPage.tsx')).text();
const dependencyVersion=source.match(/react\.js\?v=([^"']+)/)?.[1];
assert.ok(dependencyVersion,'Vite dependency version must match production imports');
const output=new URL('../.local/qa/creative-request-recovery/',import.meta.url);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true,args:['--disable-features=LocalNetworkAccessChecks']});
try {
  for(const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
    page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
    page.on('console',message=>{if(message.type()==='error')console.error(message.text());});
    await page.route('**/api/**',route=>route.abort('blockedbyclient'));
    await page.route('**/__qa/creative-recovery',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main>
<script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
await import('/src/styles.css');
const {default:React}=await import('/node_modules/.vite/deps/react.js?v=${dependencyVersion}');
const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js?v=${dependencyVersion}');
const {MemoryRouter}=await import('/node_modules/.vite/deps/react-router-dom.js?v=${dependencyVersion}');
const {QueryClient,QueryClientProvider}=await import('/node_modules/.vite/deps/@tanstack_react-query.js?v=${dependencyVersion}');
const {PlatformDataProvider}=await import('/src/services/data/platform-data-provider.tsx');
const {GenerationTasksPage}=await import('/src/pages/generation-tasks/GenerationTasksPage.tsx');
const {creativeRecoveryApi}=await import('/src/services/creative-recovery-api.ts');
window.authorizations=0;window.retries=0;
creativeRecoveryApi.plan=async()=>({requestIds:['fixture-request']});
creativeRecoveryApi.acknowledge=async()=>{window.authorizations++;return {};};
const task={id:'b9a7a29e-c45d-4455-a1e9-5b48a86c5706',type:'storyboard',status:'failed',progress:0,productId:'',videoId:'',videoTitle:'对应测试视频',errorCode:'CREATIVE_EXECUTION_UNKNOWN',createdAt:'2026-12-05T05:50:19Z',updatedAt:'2026-12-05T05:57:08Z',parameters:{creativePolicyVersion:1}};
const client={generationTasks:{list:async()=>[task],retry:async()=>{window.retries++;return task;}}};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})},React.createElement(MemoryRouter,null,React.createElement(PlatformDataProvider,{client},React.createElement(GenerationTasksPage)))));
</script></body></html>`}));
    await page.goto(origin+'/__qa/creative-recovery');
    await page.getByRole('button',{name:'重试',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'确认重新请求创意模型'});
    await dialog.waitFor();
    const confirm=dialog.getByRole('button',{name:'授权重新请求'});
    assert.equal(await confirm.isDisabled(),true);
    assert.equal(await page.evaluate(()=>window.authorizations),0);
    await page.screenshot({path:fileURLToPath(new URL('recovery-'+width+'.png',output)),fullPage:true});
    assert.equal(await dialog.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
    const bounds=await dialog.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1);
    await dialog.getByRole('checkbox').check();
    assert.equal(await confirm.isEnabled(),true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.authorizations),0);
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await dialog.getByRole('checkbox').check();await confirm.click();
    await page.waitForFunction(()=>window.retries===1);
    assert.equal(await page.evaluate(()=>window.authorizations),1);
    assert.deepEqual(errors,[]);
    console.log('PASS creative recovery desktop/mobile consent, cancellation and one retry:',width);
    await page.close();
  }
} finally {await browser.close();}
