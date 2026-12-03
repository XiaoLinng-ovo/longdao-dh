import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const root=resolve('.'),output=resolve('artifacts/native-timing');
await mkdir(output,{recursive:true});
let server,browser;
try{
  server=await createServer({root:resolve('apps/web'),server:{host:'127.0.0.1',port:5297,strictPort:true,fs:{allow:[root]}},plugins:[{
    name:'native-timing-fixture',configureServer(instance){instance.middlewares.use(async(req,res,next)=>{
      if(req.url==='/__qa/native-timing'){
        const html='<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;overflow:auto;height:auto"><div id="root"></div><script type="module" src="/@fs/'+root.replaceAll('\\','/')+'/tests/fixtures/native-timing.tsx"></script></body></html>';
        res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;
      }
      if(req.url?.startsWith('/api/')){res.statusCode=403;res.end('QA blocks live requests');return;}
      next();
    });},
  }]});
  await server.listen();browser=await chromium.launch({headless:true});
  const results=[];
  for(const width of [1440,390,360]){
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:5297/__qa/native-timing');
    const mode=page.getByLabel('时长模式');
    await mode.waitFor();assert.equal(await mode.inputValue(),'preserve-native');
    await mode.selectOption('strict');assert.equal(await mode.inputValue(),'strict');
    await mode.selectOption('preserve-native');
    await page.getByText('镜头已生成，后期处理待完成',{exact:true}).waitFor();
    await page.getByText(/不新增模型生成费用/).waitFor();
    await page.getByText('时长待核对，已有生成记录已保留',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.screenshot({path:resolve(output,'native-'+width+'.png'),fullPage:true});
    assert.deepEqual(errors,[]);results.push({width,status:'passed',errors});await page.close();
  }
  await writeFile(resolve(output,'report.json'),JSON.stringify({status:'passed',liveCalls:0,results},null,2));
  console.log(JSON.stringify({status:'passed',liveCalls:0,results}));
}finally{await browser?.close();await server?.close();}
