import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {execFileSync} from 'node:child_process';
const origin=process.env.STORYBOARD_UI_URL??'http://127.0.0.1:5283';
const output=new URL('../artifacts/fission-partial-clips/',import.meta.url);
await mkdir(output,{recursive:true});
const preview=fileURLToPath(new URL('fixture-preview.mp4',output));
execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=size=180x320:rate=24:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',preview],{windowsHide:true,timeout:30000});
const media=await readFile(preview);
const fixture=fileURLToPath(new URL('./fixtures/fission-partial-clips.tsx',import.meta.url)).replaceAll('\\','/');
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;height:auto;overflow:auto"><main id="root" style="width:100%;max-width:1000px;min-width:0;padding:16px;margin:auto"></main><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/'+fixture+'"></script></body></html>';
const browser=await chromium.launch({headless:true});
try{for(const width of [1440,390,360]){
  const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
  try{
    await context.grantPermissions(['local-network-access'],{origin});
    const page=await context.newPage(),errors=[],writes=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(request.method()!=='GET')writes.push(path);
      if(path==='/api/v1/generation-tasks/partial-task/clips')return route.fulfill({json:{data:{taskId:'partial-task',status:'failed',clips:[{assetId:'partial',variant:1,shot:1,url:'/api/v1/assets/partial/content'}]},error:null}});
      if(path==='/api/v1/assets/partial/content')return route.fulfill({contentType:'video/mp4',body:media});
      throw new Error('Unexpected API '+path);
    });
    await page.route('**/__qa/partial-clips',route=>route.fulfill({contentType:'text/html',body:html}));
    await page.goto(origin+'/__qa/partial-clips');
    const video=page.getByLabel('第 1 版 · 镜头 1');await video.waitFor();
    await video.evaluate(node=>{node.preload='auto';node.load();});
    await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0);
    await video.evaluate(node=>node.play());await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0);
    const download=page.waitForEvent('download');await page.getByRole('button',{name:'下载片段'}).click();
    const file=await download;assert.equal(await file.failure(),null);assert.ok(file.suggestedFilename().endsWith('.mp4'));
    await page.getByRole('button',{name:'重试失败部分'}).click();await page.getByText('已进入续跑确认').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    assert.equal(await page.locator('button,a').evaluateAll(nodes=>nodes.some(node=>node.scrollWidth>node.clientWidth+1)),false);
    await page.screenshot({path:fileURLToPath(new URL(width+'.png',output)),fullPage:true});
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log('PASS '+width+': partial playback/download, retry entry, no overflow or paid requests');
  }finally{await context.close();}
}}finally{await browser.close();}
