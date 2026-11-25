import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {buildApp} from '../apps/server/src/app.ts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {archiveAsset,archiveGenerationTask,archiveCompletedGeneration} from '../apps/server/src/modules/resource-center-service.ts';
import {billingTestDatabase} from './billing-test-database.mts';

// Resource, history and management requests run real HTTP handlers against a disposable PostgreSQL database.
// Only media bytes use local files; no workers, provider calls or production writes are involved.
const output=new URL('../artifacts/resource-center-phase-four-five/',import.meta.url);
await mkdir(output,{recursive:true});
const covers=await Promise.all(['skincare1.jpg','skincare2.jpg','home.jpg'].map(name=>readFile(new URL('../demo/assets/covers/'+name,import.meta.url))));
const movie=await readFile(new URL('../抖音参考视频-de32d7b1-1794899712698.mp4',import.meta.url));
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
const browser=await chromium.launch({headless:true});
const org=randomUUID(),workspace=randomUUID(),owner=randomUUID(),batch=randomUUID(),batchItem=randomUUID(),task=randomUUID(),active=randomUUID();
const media=new Map<string,Buffer>(),results:unknown[]=[];
try{
  await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Resource browser QA']);
  await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'资源中心验收空间']);
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[owner,owner+'@fixture.invalid','资源验收']);
  await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[owner,workspace,'brand_operator']);
  const token=(await createSession(owner,workspace)).token;
  const addAsset=async(type:string,bytes:Buffer,metadata={})=>{
    const id=randomUUID();media.set(id,bytes);
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1::uuid,$2,'fixture',$1::text,$3,$4,$5,'ready',$6)`,[id,workspace,type,type==='video'?'video/mp4':'image/jpeg',bytes.length,metadata]);return id;
  };
  for(let i=0;i<3;i++){
    const id=await addAsset('image',covers[i]);
    const resource=await withTransaction(c=>archiveAsset(c,{workspaceId:workspace,userId:owner,type:'upload',sourceId:id},id));
    await query('UPDATE resource_items SET title=$1 WHERE id=$2',[['护肤产品主图','精华产品细节图','家居场景参考图'][i],resource]);
  }
  const video=await addAsset('video',movie,{variantIndex:2,renderMode:'ai-original'}),thumb=await addAsset('thumbnail',covers[0]);
  await query('UPDATE assets SET source_asset_id=$1 WHERE id=$2',[video,thumb]);
  const material=(await query('INSERT INTO video_materials(workspace_id,title,asset_id) VALUES($1,$2,$3) RETURNING id',[workspace,'护肤产品裂变成片',video]))!.rows[0].id;
  await query(`INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key,title) VALUES($1::uuid,$2,$3,$1::text,'qa','资源中心浏览器验收')`,[batch,workspace,owner]);
  await query('INSERT INTO fission_batch_items(id,batch_id,workspace_id,source_video_id,position) VALUES($1,$2,$3,$4,0)',[batchItem,batch,workspace,material]);
  for(const [id,status] of [[task,'failed'],[active,'running']]){
    await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,progress,parameters) VALUES($1::uuid,$2,$3,'product-video',$4,$1::text,42,'{"renderMode":"ai-original"}')`,[id,workspace,owner,status]);
  }
  await query(`INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision) VALUES($1,$2,$3,$4,'generate',2,3)`,[task,batch,batchItem,workspace]);
  await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,3,$3)',[workspace,task,[video]]);
  await withTransaction(async c=>{await archiveCompletedGeneration(c,workspace,task);await archiveGenerationTask(c,workspace,active);});
  const baseline=async()=>({tasks:(await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,charges:(await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n});
  const before=await baseline();
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage();
    const errors:string[]=[],mutations:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      const assetId=path.match(/^\/api\/v1\/assets\/([^/]+)\/content$/)?.[1];
      if(assetId&&media.has(assetId))return route.fulfill({contentType:assetId===video?'video/mp4':'image/jpeg',body:media.get(assetId)});
      if(!['GET','HEAD'].includes(request.method())){
        mutations.push(request.method()+' '+path);
        assert.ok(path==='/api/v1/resource-center/manage'||path.startsWith('/api/v1/resource-center/items/')||/^\/api\/v1\/fission-batches\/[^/]+\/copy$/.test(path),'Unexpected mutation: '+path);
      }
      const response=await app.inject({method:request.method() as 'GET',url:path+url.search,headers:{authorization:'Bearer '+token,'content-type':request.headers()['content-type']??'application/json'},...(request.postData()?{payload:request.postData()!}:{})});
      return route.fulfill({status:response.statusCode,contentType:response.headers['content-type'] as string??'application/json',body:response.body});
    });
    try{
      await page.goto((process.env.RESOURCE_CENTER_UI_URL??'http://127.0.0.1:5174')+'/resource-center');
      await page.getByRole('button',{name:'查看 护肤产品主图',exact:true}).waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll<HTMLImageElement>('.rc-cover img')].every(img=>img.complete&&img.naturalWidth>0));
      assert.equal(await page.locator('video').count(),0);assert.equal(await page.locator('.toast').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('gallery-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'查看 护肤产品主图',exact:true}).click();
      await page.getByRole('button',{name:'重命名',exact:true}).click();await page.getByLabel('资源名称').fill('我的商品参考图 '+width);await page.getByRole('button',{name:'保存名称',exact:true}).click();
      await page.getByRole('dialog').getByRole('heading',{name:'我的商品参考图 '+width,exact:true}).waitFor();
      await page.screenshot({path:fileURLToPath(new URL('rename-'+width+'.png',output)),fullPage:true});
      await page.keyboard.press('Escape');await page.locator('.toast').waitFor({state:'detached',timeout:5000});
      await page.getByLabel('选择当前已加载资源').check();await page.getByRole('button',{name:'移出所选',exact:true}).click();
      await page.screenshot({path:fileURLToPath(new URL('bulk-confirm-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'确认移出',exact:true}).click();await page.getByText('暂无图片',{exact:true}).waitFor();
      await page.getByLabel('资源范围').selectOption('hidden');await page.getByRole('button',{name:'查看 我的商品参考图 '+width,exact:true}).waitFor();
      await page.screenshot({path:fileURLToPath(new URL('hidden-'+width+'.png',output)),fullPage:true});
      await page.getByLabel('选择当前已加载资源').check();await page.getByRole('button',{name:'恢复所选',exact:true}).click();await page.getByText('暂无图片',{exact:true}).waitFor();
      await page.getByLabel('资源范围').selectOption('visible');await page.getByRole('button',{name:'查看 我的商品参考图 '+width,exact:true}).waitFor();
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});
      await page.getByRole('tab',{name:/AI视频/}).click();await page.getByText('部分成片已保存，任务失败',{exact:true}).waitFor();
      assert.equal(await page.getByRole('progressbar',{name:'生成进度'}).getAttribute('value'),'42');
      assert.equal(await page.locator('video').count(),0);assert.equal(await page.locator('.toast').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('generation-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'查看 护肤产品裂变成片',exact:true}).click();
      await page.getByRole('button',{name:'复制参数新建',exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'返回工作台'}).getAttribute('href'),'/content-fission/batches/'+batch+'?itemId='+batchItem+'&taskId='+task);
      await page.getByText('全部执行记录与重试历史',{exact:true}).click();await page.getByText('共 1 次记录',{exact:true}).waitFor();
      assert.equal(await page.locator('video').count(),1);
      await page.screenshot({path:fileURLToPath(new URL('generation-detail-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'复制参数新建',exact:true}).click();await page.waitForURL(/\/content-fission\/batches\//);
      assert.ok(!page.url().includes(batch));assert.deepEqual(await baseline(),before);
      assert.deepEqual(errors,[]);results.push({width,realApi:true,mediaFixturesOnly:true,rename:true,hideRestore:true,partialOutputs:true,progress:true,copyNoGeneration:true,noOverflow:true,errors});
      // Restore the personal title for the next viewport, without touching other data.
      await query('UPDATE resource_user_state SET title_override=NULL WHERE workspace_id=$1 AND user_id=$2',[workspace,owner]);
      console.log('PASS real API browser '+width);
    }finally{await context.close();}
  }
  await writeFile(new URL('browser-report.json',output),JSON.stringify({mode:'real handlers + disposable database + media fixture bytes',results,before,after:await baseline()},null,2));
}finally{await browser.close();await app.close();await dispose();}

