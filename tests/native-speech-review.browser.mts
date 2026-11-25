import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright';

// Isolated browser fixture mounts the real component; every API call is intercepted.
const temp=await mkdtemp(join(tmpdir(),'native-review-browser-'));
const output=resolve('.local/native-speech-review-browser');await mkdir(output,{recursive:true});
const html=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NativeSpeechReviewDialog} from '/src/pages/generation-tasks/NativeSpeechReviewDialog.tsx';
import '/src/styles.css';import '/src/styles/reference.css';import '/src/styles/app-theme.css';
createRoot(document.getElementById('root')).render(React.createElement(NativeSpeechReviewDialog,{taskId:'fixture',onClose:()=>{},onResume:()=>{window.resumed=true;}}));
</script></body></html>`;
const server=await createServer({root:resolve('apps/web'),configFile:resolve('apps/web/vite.config.ts'),server:{host:'127.0.0.1',port:0,strictPort:false,open:false},plugins:[{name:'native-review-fixture',configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!=='/__native-review')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html));});}}]});
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
try{
  execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=size=240x320:rate=24:duration=1','-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',join(temp,'mock.mp4')]);
  const video=await readFile(join(temp,'mock.mp4'));
  await server.listen();const address=server.httpServer!.address();assert.ok(address&&typeof address!=='string');
  browser=await chromium.launch({headless:true});
  for(const width of [1440,390,360]){
    const page=await browser.newPage({viewport:{width,height:width>600?1000:844}}),errors:string[]=[],writes:unknown[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    const shot={assetId:'shot',variant:1,shot:1,url:'/mock-native.mp4',receiptKey:'a'.repeat(64),expected:'运动日常，也想穿得合心意。这件男士针织长袖，先看整体，再看细节。',actual:'运动日常也想穿的核心衣 这件男士针织长袖 先看整体 再看细节',verdict:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',canApprove:true,approval:null};
    await page.route('**/api/**',async route=>{
      assert.ok(route.request().url().endsWith('/generation-tasks/fixture/native-speech-review'));
      if(route.request().method()==='POST'){writes.push(route.request().postDataJSON());await route.fulfill({json:{data:{saved:true}}});}
      else await route.fulfill({json:{data:{taskId:'fixture',status:'failed',shots:[shot]}}});
    });
    await page.route('**/mock-native.mp4',route=>route.fulfill({contentType:'video/mp4',body:video}));
    await page.goto('http://127.0.0.1:'+address.port+'/__native-review');
    await page.getByText(shot.expected,{exact:true}).waitFor();assert.equal(await page.locator('vite-error-overlay').count(),0);
    const dialog=page.getByRole('dialog'),box=await dialog.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1);
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.waitForFunction(()=>{const v=document.querySelector('video');return v&&v.readyState>=2&&v.videoWidth>0;});
    await page.screenshot({path:join(output,'review-'+width+'.png'),fullPage:true});
    assert.equal(await page.getByRole('checkbox').isDisabled(),true);
    await page.locator('video').evaluate(async v=>{v.muted=true;await v.play();});
    await page.getByRole('checkbox').waitFor();await page.waitForFunction(()=>!(document.querySelector('input[type=checkbox]') as HTMLInputElement).disabled);
    await page.getByRole('checkbox').check();await page.getByLabel('核听结论').fill('模拟核听：验证交互，不判定真实口播');
    await page.getByRole('button',{name:'确认原声',exact:true}).click();await page.getByText('复核操作已保存').waitFor();
    assert.equal(writes.length,1);assert.equal((writes[0] as {listened:boolean}).listened,true);
    assert.equal(await page.evaluate(()=>Boolean((window as unknown as {resumed?:boolean}).resumed)),false);
    await page.getByRole('button',{name:'恢复任务'}).click();assert.equal(await page.evaluate(()=>(window as unknown as {resumed:boolean}).resumed),true);
    assert.deepEqual(errors,[]);console.log('PASS native review browser '+width+': media, layout, approval, explicit resume');await page.close();
  }
}finally{await browser?.close();await server.close();await rm(temp,{recursive:true,force:true});}
