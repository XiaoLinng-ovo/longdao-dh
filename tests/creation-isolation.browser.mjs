import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const root=process.cwd(),output=resolve('artifacts/creation-isolation');
await mkdir(output,{recursive:true});
let server,browser;
try{
  server=await createServer({root:resolve('apps/web'),define:{'import.meta.env.VITE_API_MODE':'"server"','import.meta.env.VITE_API_BASE_URL':'"same-origin"'},server:{host:'127.0.0.1',port:5298,strictPort:true,fs:{allow:[root]}},plugins:[{
    name:'creation-isolation-fixture',enforce:'pre',
    transform(_code,id){if(id.replaceAll('\\','/').endsWith('/FissionCreativeWorkspace.tsx'))return `import React from 'react';export function FissionCreativeWorkspace({item,onDraftChange}){return React.createElement('section',null,React.createElement('output',{'aria-label':'测试草稿'},item.draft.requiredFacts?.[0]??'新建空草稿'),React.createElement('button',{onClick:()=>onDraftChange({requiredFacts:['ACCOUNT_A_PRIVATE_DRAFT']})},'编辑测试草稿'));}`;},
    configureServer(instance){instance.middlewares.use(async(req,res,next)=>{
      if(req.url==='/__qa/creation-isolation'){
        const html='<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;height:auto;overflow:auto"><div id="root"></div><script type="module" src="/@fs/'+root.replaceAll('\\','/')+'/tests/fixtures/creation-isolation.tsx"></script></body></html>';
        res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;
      }
      if(req.url?.startsWith('/api/')||req.url==='/__qa/session'){res.statusCode=403;res.end('QA blocks live requests');return;}
      next();
    });},
  }]});
  await server.listen();browser=await chromium.launch({headless:true});const results=[];
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:950}}),page=await context.newPage(),errors=[],records=new Map(),keys=new Map();
    let user='user-a',creates=0,paidCalls=0;
    const session=()=>({id:user,workspaceId:'company-a',email:user+'@qa.invalid',displayName:user,role:'brand_operator'});
    page.on('pageerror',error=>errors.push(error.message));
    await context.route('**/__qa/session',async route=>{
      if(route.request().method()==='POST')user=route.request().postData();
      await route.fulfill({json:session()});
    });
    await context.route('**/api/**',async route=>{
      const req=route.request(),path=new URL(req.url()).pathname,headers=req.headers(),body=req.postDataJSON();
      const reply=(status,data,error=null)=>route.fulfill({status,json:{data,error}});
      if(headers['x-expected-user-id']!==user||headers['x-expected-workspace-id']!=='company-a')return reply(409,null,{code:'SESSION_CONTEXT_CHANGED'});
      if(path==='/api/v1/fission-batches'&&req.method()==='POST'){
        assert.equal(body.legacy,undefined);const key=user+':'+body.requestKey;
        if(keys.has(key))return reply(200,records.get(keys.get(key)).data);
        const id='batch-'+(++creates),data={id,title:'测试创作',status:'draft',paused:false,stopped:false,planned:1,completed:0,items:[{id:id+'-item',sourceVideoId:'source',productId:'product',position:0,count:1,revision:1,draft:{},state:'pending',completed:0,readiness:'',storyboardToken:null,storyboardConfirmed:false,source:{title:'相同测试素材',creatorName:'测试',platform:'测试',productName:'相同测试商品',available:true},tasks:[]}]};
        keys.set(key,id);records.set(id,{owner:user,data});return reply(200,data);
      }
      const match=path.match(/^\/api\/v1\/fission-batches\/([^/]+)(?:\/items\/[^/]+)?$/),record=match&&records.get(match[1]);
      if(!record||record.owner!==user)return reply(404,null,{code:'FISSION_BATCH_NOT_FOUND',message:'创作记录不存在或无权访问'});
      if(req.method()==='PATCH'){Object.assign(record.data.items[0].draft,body.draft);record.data.items[0].revision++;}
      if(!['GET','PATCH'].includes(req.method())){paidCalls++;return reply(403,null,{code:'QA_GENERATION_DISABLED'});}
      return reply(200,record.data);
    });
    await page.goto('http://127.0.0.1:5298/__qa/creation-isolation');
    await page.getByRole('button',{name:'选品后进入裂变'}).waitFor({timeout:15000}).catch(async error=>{
      await page.screenshot({path:resolve(output,'failure.png'),fullPage:true});
      throw Error(error.message+'\n'+JSON.stringify({errors,body:await page.locator('body').innerText()}));
    });
    await page.getByRole('button',{name:'选品后进入裂变'}).click();
    await page.getByLabel('测试草稿').filter({hasText:'新建空草稿'}).waitFor();
    const first=await page.getByLabel('当前路径').innerText();assert.match(first,/\/batches\/batch-1$/);
    const saved=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().includes('/items/'));
    await page.getByRole('button',{name:'编辑测试草稿'}).click();await saved;
    await page.getByRole('link',{name:'返回裂变',exact:true}).click();
    await page.getByRole('heading',{name:'创作记录入口'}).waitFor();assert.equal(creates,1);
    await page.getByLabel('历史记录地址').fill(first);await page.getByRole('button',{name:'打开指定记录'}).click();
    await page.getByLabel('测试草稿').filter({hasText:'ACCOUNT_A_PRIVATE_DRAFT'}).waitFor();assert.equal(creates,1);
    await page.getByRole('link',{name:'重新选品'}).click();
    await page.getByRole('button',{name:'选品后进入裂变'}).click();
    await page.getByLabel('测试草稿').filter({hasText:'新建空草稿'}).waitFor();
    assert.notEqual(await page.getByLabel('当前路径').innerText(),first);assert.equal(creates,2);
    await page.getByLabel('历史记录地址').fill(first);await page.getByRole('button',{name:'打开指定记录'}).click();
    await page.getByLabel('测试草稿').filter({hasText:'ACCOUNT_A_PRIVATE_DRAFT'}).waitFor();assert.equal(creates,2);
    await page.getByRole('button',{name:'切换测试账号'}).click();
    await page.getByLabel('当前账号').filter({hasText:'user-b'}).waitFor();
    await page.getByLabel('历史记录地址').fill(first);await page.getByRole('button',{name:'打开指定记录'}).click();
    await page.getByRole('alert').filter({hasText:'创作记录不存在或无权访问'}).waitFor();
    assert.equal(await page.getByText('ACCOUNT_A_PRIVATE_DRAFT',{exact:true}).count(),0);
    await page.getByRole('link',{name:'重新选品'}).click();await page.getByRole('button',{name:'选品后进入裂变'}).click();
    await page.getByLabel('测试草稿').filter({hasText:'新建空草稿'}).waitFor();assert.equal(creates,3);assert.equal(paidCalls,0);
    assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.screenshot({path:resolve(output,'isolation-'+width+'.png'),fullPage:true});
    results.push({width,status:'passed',creates,paidCalls,errors});await context.close();
  }
  await writeFile(resolve(output,'report.json'),JSON.stringify({status:'passed',liveCalls:0,results},null,2));console.log(JSON.stringify({status:'passed',liveCalls:0,results}));
}finally{await browser?.close();await server?.close();}
