import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {extractVideoPoster} from '../apps/server/src/infrastructure/video-ingest.js';

const origin=process.env.RESOURCE_CENTER_UI_URL??'http://127.0.0.1:5173';
const directory=new URL('../artifacts/resource-task-separation/browser/',import.meta.url);
await mkdir(directory,{recursive:true});
const poster=await extractVideoPoster(await readFile(new URL('../demo/assets/videos/bottle-1.mp4',import.meta.url)));
const now=new Date().toISOString(),taskId='11111111-1111-4111-8111-111111111111',missingId='22222222-2222-4222-8222-222222222222';
const browser=await chromium.launch({headless:true}),results:unknown[]=[];
try{
  for(const width of [1440,390,360]){
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage();
    const errors:string[]=[],writes:string[]=[],listFilters:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    const resources=['完整商品展示','已保存的部分成片','文件异常成片'].map((title,index)=>({
      id:'resource-'+index,title,category:'ai-video',assetId:'asset-'+index,assetIds:['asset-'+index],materialId:null,
      generationTaskId:taskId,variantIndex:index+1,generationVersion:2,subtype:'ai-original',productId:null,
      savedAt:now,createdAt:now,expiresAt:new Date(Date.now()+15*86400000).toISOString(),
      coverUrl:index===2?null:'/api/v1/resource-center/items/resource-'+index+'/cover',
      sources:[{type:'generation',id:taskId,slot:'asset-'+index,createdAt:now}],favorite:false,liked:false,
      width:720,height:1280,durationSeconds:6,mimeType:'video/mp4',byteSize:100,
      status:index===2?'unavailable':'ready',taskStatus:index===1?'failed':'succeeded',
      permittedActions:{preview:index!==2,download:index!==2,openWorkspace:true}}));
    const task=(id:string)=>({id,type:'product-video',status:id===missingId?'succeeded':'failed',progress:100,
      productName:'服装商品',videoTitle:'第一条参考素材',productId:null,videoId:null,createdAt:now,updatedAt:now});
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      if(!['GET','HEAD'].includes(request.method())){writes.push(request.method()+' '+path);return route.abort();}
      if(path.endsWith('/cover'))return route.fulfill({contentType:poster.mimeType,body:poster.buffer});
      let data:unknown={items:[],total:0};
      if(path==='/api/health')data={status:'healthy',database:'connected'};
      else if(path==='/api/auth/me')data={id:'fixture-user',workspaceId:'fixture-space',role:'brand_operator',email:'qa@test.invalid',displayName:'测试运营'};
      else if(path==='/api/v1/settings/public')data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY'}};
      else if(path==='/api/v1/workspaces')data=[{id:'fixture-space',name:'服装工作空间'}];
      else if(path==='/api/v1/products')data=[];
      else if(path==='/api/v1/resource-center/active-generations')data={items:[],hasMore:false};
      else if(path==='/api/v1/resource-center/summary')data={categories:{image:0,video:0,'ai-video':3},total:3};
      else if(path==='/api/v1/resource-center/items'){
        listFilters.push(url.searchParams.get('generationTaskId')??'');
        const items=url.searchParams.get('category')==='ai-video'?resources:[];
        data={items,total:items.length,pageInfo:{hasMore:false,nextCursor:null}};
      }else if(path==='/api/v1/resource-center/health')data={generation:{tasks:1,missingSources:0,exhaustedTasks:0,missingOutputTasks:1},snapshots:{snapshots:0,failed:0,missing:0,pending:0},checkedAt:now};
      else if(path==='/api/v1/resource-center/health/issues')data={items:[{id:missingId,status:'succeeded',createdAt:now,missingSources:0,recoveryEvents:0,recoveryExhausted:false,attempts:0,outputMissing:true}],pageInfo:{hasMore:false,nextCursor:null}};
      else if(path.startsWith('/api/v1/resource-center/generation/'))data=path.endsWith(missingId)?{id:missingId,status:'succeeded',items:[],savedCount:0,outputState:'missing'}:{id:taskId,status:'failed',items:resources.slice(0,2),savedCount:2,outputState:'saved'};
      else if(path.startsWith('/api/v1/generation-tasks/'))data=path.endsWith('/versions')?[]:task(path.split('/').at(-1)!);
      else if(path==='/api/v1/generation-tasks')data={items:[task(taskId)],total:1,page:1,pageSize:20};
      else if(path.startsWith('/api/v1/resource-center/items/'))data=resources.find(item=>path.endsWith(item.id));
      await route.fulfill({contentType:'application/json',body:JSON.stringify({data,error:null})});
    });
    try{
      await page.goto(origin+'/resource-center?taskId='+taskId);
      await page.getByRole('heading',{name:'已保存的部分成片',exact:true}).waitFor();
      assert.equal(await page.locator('.rc-grid article').count(),3);
      assert.equal(await page.getByRole('heading',{name:'视频生成任务',exact:true}).count(),0);
      const partial=page.locator('article').filter({has:page.getByRole('heading',{name:'已保存的部分成片',exact:true})});
      assert.ok((await partial.innerText()).includes('部分成片 · 任务失败'));
      const unavailable=page.locator('article').filter({has:page.getByRole('heading',{name:'文件异常成片',exact:true})});
      assert.equal(await unavailable.getByRole('button',{name:/下载/}).count(),0);
      assert.ok(listFilters.includes(taskId));
      for(const image of await page.locator('.rc-cover img').all())await image.evaluate((element:HTMLImageElement)=>element.decode());
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('gallery-'+width+'.png',directory)),fullPage:true});
      await partial.getByRole('link',{name:'查看生成任务'}).click();
      await page.getByText('部分成片已保存 · 2 条',{exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'查看关联成片'}).getAttribute('href'),'/resource-center?taskId='+taskId);
      await page.goto(origin+'/generation-tasks?taskId='+missingId);
      await page.getByText('任务已完成，但没有有效成片，待核查',{exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'查看关联成片'}).count(),0);
      await page.goto(origin+'/resource-center');await page.getByRole('button',{name:'归档检查',exact:true}).click();
      await page.getByText('无有效成片，需核查任务',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'修复索引',exact:true}).count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('diagnosis-'+width+'.png',directory)),fullPage:true});
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.equal(await page.locator('vite-error-overlay').count(),0);
      results.push({width,realCovers:true,taskFiltered:true,partialOutputAccessible:true,missingOutputDiagnosed:true,noPlaceholder:true,noWrites:true,noOverflow:true});
      console.log('PASS resource/task separation '+width);
    }finally{await context.close();}
  }
  await writeFile(new URL('report.json',directory),JSON.stringify({mode:'isolated API fixtures, real decoded cover frames, no mutations',results},null,2));
}finally{await browser.close();}
