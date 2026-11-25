import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const root = resolve('.'), output = resolve('artifacts/reference-guidance');
await mkdir(output,{recursive:true});
let server;
server=await createServer({root:resolve('apps/web'),server:{host:'127.0.0.1',port:5296,strictPort:true,fs:{allow:[root]}},plugins:[{
  name:'reference-guidance-fixture',configureServer(instance){instance.middlewares.use(async(req,res,next)=>{
    if(req.url==='/__qa/reference-guidance'){
      const html='<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;overflow:auto;height:auto"><div id="root"></div><script type="module" src="/@fs/'+root.replaceAll('\\','/')+'/tests/fixtures/reference-guidance.tsx"></script></body></html>';
      res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;
    }
    if(req.url?.startsWith('/api/')){res.statusCode=403;res.end('QA blocks live requests');return;}
    next();
  });},
}]});
let browser;
try{
  await server.listen();browser=await chromium.launch({headless:true});const results=[];
  for(const width of [1440,390,360]){
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:5296/__qa/reference-guidance');
    await page.getByText('参考资料不足，已按商品资料继续创作',{exact:true}).waitFor();
    await page.getByText('新脚本创作中',{exact:true}).waitFor();
    assert.equal(await page.getByRole('alert').count(),0);
    assert.equal(await page.getByText('Internal reference error').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    const reference=page.getByTestId('content.stage.transcript');
    assert.equal(await reference.getAttribute('data-state'),'succeeded');
    assert.equal(await reference.getByRole('progressbar').getAttribute('aria-valuenow'),'100');
    await page.screenshot({path:resolve(output,'reference-'+width+'.png'),fullPage:true});
    assert.deepEqual(errors,[]);results.push({width,status:'passed',errors});await page.close();
  }
  await writeFile(resolve(output,'report.json'),JSON.stringify({status:'passed',liveCalls:0,results},null,2));
  console.log(JSON.stringify({status:'passed',liveCalls:0,results}));
}finally{await browser?.close();await server.close();}
