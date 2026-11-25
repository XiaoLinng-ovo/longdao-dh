import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { originalTargetDurations, planOriginalSegments } from '../apps/server/src/infrastructure/original-segmentation.ts';

// Render the production panel in a Vite harness; all API traffic is intercepted.
const origin=process.env.SEGMENT_UI_URL??'http://127.0.0.1:5173';
const output=new URL('../artifacts/original-segmentation/',import.meta.url);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true});
try {
  for(const width of [1440,390,360]) {
    const context=await browser.newContext({viewport:{width,height:1000}});
    await context.grantPermissions(['local-network-access'],{origin});
    try {
      const page=await context.newPage(),errors=[];
      let savedDuration=30,savedMode='cut',saveCount=0,previewCount=0,failPreview=false;
      page.on('pageerror',error=>{errors.push(error.message);console.error('Browser error:',error.message);});
      page.on('console',message=>{if(message.type()==='error')console.error('Browser console:',message.text());});
      page.on('requestfailed',request=>console.error('Request failed:',request.url(),request.failure()?.errorText));
      const config=()=>({configId:'platform:video_generation',model:'seedance-2.0',size:'720x1280',durationSeconds:savedDuration,
        transitionMode:savedMode,allowedDurations:originalTargetDurations,canEdit:false,canEditParameters:true,connections:[]});
      await page.route('**/api/**',async route=>{
        const request=route.request(),path=new URL(request.url()).pathname;
        let data,status=200,error=null;
        if(path.endsWith('/fission-pipeline/video-config')) {
          if(request.method()==='PUT') { const body=request.postDataJSON();savedDuration=body.durationSeconds;savedMode=body.transitionMode;saveCount++; }
          data=config();
        } else if(path.endsWith('/fission-pipeline/video-plan')) {
          previewCount++;
          const body=request.postDataJSON();
          assert.equal(body.model,undefined,'ordinary users never override the model');
          if(failPreview) {failPreview=false;status=503;error={message:'预案暂时不可用'};}
          else data={...planOriginalSegments(body.durationSeconds,'seedance-2.0'),model:'seedance-2.0',transitionMode:body.transitionMode,
            frameConstraints:{firstLastFrames:false,status:'unverified',reason:'Not verified'}};
        } else if(path.endsWith('/fission-pipeline/products/fixture-product')) {
          data={name:'白色水杯',appearance:'白色杯身',facts:['容量500ml'],prohibitedClaims:'',imageAssetIds:[],revision:'fixture'};
        } else throw new Error('Unexpected API request; no generation is permitted: '+request.method()+' '+path);
        await route.fulfill({status,contentType:'application/json',body:JSON.stringify({data,error})});
      });
      await page.route('**/__qa/long-video',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root" class="creative-workspace" style="max-width:1100px;margin:auto;padding:16px"></main>
        <script type="module">
          import RefreshRuntime from '/@react-refresh';
          RefreshRuntime.injectIntoGlobalHook(window);
          window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
          await import('/src/styles.css');
          await import('/src/pages/content-fission/fission-batch.css');
          const {default:React}=await import('/node_modules/.vite/deps/react.js');
          const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');
          const {OriginalCreativePanel}=await import('/src/pages/content-fission/OriginalCreativePanel.tsx');
          ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(OriginalCreativePanel,{productId:'fixture-product',operatorMode:true,busy:false,method:null,onReady:()=>{},onProductSaved:()=>{}}));
        </script></body></html>`}));
      await page.goto(origin+'/__qa/long-video');
      await page.locator('.fission-video-settings > summary').click();
      const duration=page.getByRole('combobox',{name:/^成片时长/});
      try {await duration.waitFor({state:'attached',timeout:10000});}
      catch(error) {console.error('Panel text:',await page.locator('body').innerText());throw error;}
      assert.equal(await duration.inputValue(),'30','saved long duration must not reset');
      const preview=page.getByLabel('分段预案',{exact:true});
      await preview.getByText(/30 秒 · 4 段/).waitFor();
      assert.equal(await preview.getByRole('listitem').count(),4);
      assert.equal(saveCount,0,'preview never saves configuration');
      for(const [seconds,count] of [[4,1],[15,2],[30,4]]) {
        await duration.selectOption(String(seconds));
        await preview.getByText(new RegExp(seconds+' 秒 · '+count+' 段')).waitFor();
        await page.getByRole('button',{name:'保存视频生成配置',exact:true}).click();
        await page.getByRole('status').filter({hasText:'视频时长已保存'}).waitFor();
        assert.equal(savedDuration,seconds);
      }
      assert.equal(saveCount,3);
      const mode=page.getByRole('combobox',{name:'镜头衔接',exact:true});
      assert.equal(await mode.inputValue(),'cut');
      await mode.selectOption('tail-reference');
      await preview.getByText(/尾帧参考接续 · 效果待真实样片验证/).waitFor();
      assert.equal(savedMode,'cut','preview never changes the saved mode');
      await page.getByRole('button',{name:'保存视频生成配置',exact:true}).click();
      await page.getByRole('status').filter({hasText:'视频生成配置已保存'}).waitFor();
      assert.equal(savedMode,'tail-reference');
      assert.equal(saveCount,4);
      await page.locator('.fission-video-settings').screenshot({path:fileURLToPath(new URL(width+'.png',output))});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'no root overflow');
      const overlaps=await preview.getByRole('listitem').evaluateAll(items=>items.some(item=>{
        const texts=[...item.children].map(child=>child.getBoundingClientRect());
        return texts.some((a,i)=>texts.some((b,j)=>i<j&&a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top));
      }));
      assert.equal(overlaps,false,'segment labels must not overlap');
      failPreview=true;
      await duration.selectOption('45');
      await preview.getByText('预案暂时不可用').waitFor();
      await preview.getByRole('button',{name:'重新读取分段预案'}).click();
      await preview.getByText(/45 秒 · 5 段/).waitFor();
      assert.equal(saveCount,4,'retry only reads the proposal');
      assert.deepEqual(errors,[]);
      console.log('PASS '+width+'px: cut/tail selection, 4/15/30s preview/save, recovery, no overflow/overlap, no generation; previews='+previewCount);
    } finally {await context.close();}
  }
} finally {await browser.close();}
