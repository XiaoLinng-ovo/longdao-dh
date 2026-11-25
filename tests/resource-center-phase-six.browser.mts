import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { archiveAsset,archiveGenerationTask } from '../apps/server/src/modules/resource-center-service.ts';
import { outboxTopics,outboxEventTypes } from '../apps/server/src/infrastructure/outbox/events.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const output=new URL(process.env.RESOURCE_CENTER_BROWSER_ARTIFACT_DIR??'../artifacts/resource-center-phase-six/',import.meta.url);
await mkdir(output,{recursive:true});
const cover=await readFile(new URL('../demo/assets/covers/skincare1.jpg',import.meta.url));
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
const browser=await chromium.launch({headless:true});
const org=randomUUID(),ws=randomUUID(),owner=randomUUID(),results:unknown[]=[];
const inspectObject=S3CompatibleStorage.prototype.inspectObject;
S3CompatibleStorage.prototype.inspectObject=async()=>({byteSize:100});
const baseline=async()=>({tasks:(await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,charges:(await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n});
try {
  await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Archive health browser']);
  await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'资源归档检查空间']);
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[owner,owner+'@fixture.invalid','资源归档验收']);
  await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[owner,ws,'brand_operator']);
  const token=(await createSession(owner,ws)).token;
  const asset=async(type:string)=>{const id=randomUUID();await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
    VALUES($1::uuid,$2,'fixture',$1::text,$3,$4,100,'ready')`,[id,ws,type,type==='video'?'video/mp4':'image/jpeg']);return id;};
  const picture=await asset('image');await withTransaction(c=>archiveAsset(c,{workspaceId:ws,userId:owner,type:'upload',sourceId:picture},picture));
  const snapshot=randomUUID();await query(`INSERT INTO selection_snapshots(id,workspace_id,created_by,name,product_ids,filters)
    VALUES($1,$2,$3,'护肤商品选品快照 · 主图归档核对','{}','{}')`,[snapshot,ws,owner]);
  for(const status of ['failed','missing','pending'])await query(`INSERT INTO selection_snapshot_items(snapshot_id,source_slot,product_snapshot,archive_status)
    VALUES($1,$2,'{}',$2)`,[snapshot,status]);
  for(const width of [1440,390]) {
    const task=randomUUID(),hidden=randomUUID();
    for(const id of [task,hidden]){
      const video=await asset('video'),thumb=await asset('thumbnail');await query('UPDATE assets SET source_asset_id=$1 WHERE id=$2',[video,thumb]);
      await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,output_asset_id)
        VALUES($1::uuid,$2,$3,'product-video','failed',$1::text,$4)`,[id,ws,owner,video]);
      const placeholder=await withTransaction(c=>archiveGenerationTask(c,ws,id));
      if(id===hidden)await query('INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at) VALUES($1,$2,$3,now())',[ws,owner,placeholder]);
      await query(`INSERT INTO outbox_events(workspace_id,topic,event_type,payload,status,attempts)
        VALUES($1,$2,$3,$4,'dead',5)`,[ws,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested,JSON.stringify({taskId:id})]);
    }
    const before=await baseline(),context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage();
    const requests:{path:string;status:number}[]=[],errors:string[]=[],mutations:string[]=[];let storageAttempts=0;page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      if(/^\/api\/v1\/assets\/[^/]+\/content$/.test(path))return route.fulfill({contentType:'image/jpeg',body:cover});
      if(!['GET','HEAD'].includes(request.method())){
        mutations.push(request.method()+' '+path);
        assert.match(path,/^\/api\/v1\/resource-center\/(generation\/[^/]+\/repair|health\/storage\/check)$/);
        if(path.endsWith('/health/storage/check')&&++storageAttempts===1)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({data:null,error:{message:'服务暂不可用'},requestId:'qa-storage-retry'})});
      }
      const response=await app.inject({method:request.method() as 'GET',url:path+url.search,
        headers:{authorization:'Bearer '+token,'content-type':request.headers()['content-type']??'application/json'},
        ...(request.postData()?{payload:request.postData()!}:{})});
      requests.push({path,status:response.statusCode});
      return route.fulfill({status:response.statusCode,contentType:response.headers['content-type'] as string??'application/json',body:response.body});
    });
    try {
      await page.goto((process.env.RESOURCE_CENTER_UI_URL??'http://127.0.0.1:5174')+'/resource-center');
      await page.getByRole('button',{name:'归档检查',exact:true}).click();
      await page.getByText('生成任务 '+task.slice(0,8),{exact:true}).waitFor();
      assert.equal(mutations.length,0);assert.equal(await page.locator('.toast').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('diagnosis-'+width+'.png',output)),fullPage:true});
      for(const id of [task,hidden]){
        await page.getByRole('listitem').filter({hasText:'生成任务 '+id.slice(0,8)}).getByRole('button',{name:'修复索引'}).click();
        const confirmation=page.getByRole('region',{name:'确认修复资源索引'});await confirmation.waitFor();
        await confirmation.getByRole('button',{name:'确认修复'}).scrollIntoViewIfNeeded();
        if(id===task)await page.screenshot({path:fileURLToPath(new URL('confirm-'+width+'.png',output)),fullPage:true});
        const start=Date.now();await confirmation.getByRole('button',{name:'确认修复'}).click();
        await page.getByText('资源索引已修复，已移出资源仍保持移出状态',{exact:true}).waitFor();
        await page.getByText('生成任务 '+id.slice(0,8),{exact:true}).waitFor({state:'detached'});
        await page.locator('.toast').waitFor({state:'detached',timeout:5000});
        assert.ok(Date.now()-start>=3000,'toast should remain near 3.5 seconds');
      }
      await page.getByText('未发现生成任务索引异常',{exact:true}).waitFor();
      await page.getByLabel('检查类型').selectOption('snapshot');
      await page.getByText('失败 1 · 缺图 1 · 待处理 1',{exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'查看快照'}).getAttribute('href'),'/product-selection?snapshot='+snapshot);
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.rc-dialog *')].some(e=>e.getBoundingClientRect().right>innerWidth+1)),false);
      await page.screenshot({path:fileURLToPath(new URL('snapshots-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'关闭',exact:true}).click();
      await page.getByRole('button',{name:'文件检查',exact:true}).click();
      const selected=page.getByRole('checkbox',{name:'检查 '+picture,exact:true});await selected.check();
      const checkButton=page.getByRole('button',{name:'检查所选（1/5）',exact:true});
      const failedAt=Date.now();await checkButton.click();await page.locator('.toast').filter({hasText:'检查资源文件失败'}).waitFor();
      assert.equal(await selected.isChecked(),true);assert.equal(await checkButton.isEnabled(),true);
      await page.screenshot({path:fileURLToPath(new URL('storage-failure-'+width+'.png',output)),fullPage:true});
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});assert.ok(Date.now()-failedAt>=3000);
      assert.equal(await page.locator('.rc-error').filter({hasText:'检查资源文件失败'}).isVisible(),true);
      assert.equal(await selected.isChecked(),true);await checkButton.click();
      await page.locator('.toast').filter({hasText:'1 项资源文件检查通过'}).waitFor();
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});
      assert.equal(await selected.isChecked(),false);assert.equal(await page.locator('.rc-error').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      assert.equal((await query('SELECT count(*)::int AS n FROM resource_object_checks WHERE workspace_id=$1 AND asset_id=$2',[ws,picture]))!.rows[0].n,1);
      await page.screenshot({path:fileURLToPath(new URL('storage-retry-'+width+'.png',output)),fullPage:true});
      await page.getByRole('dialog',{name:'文件检查',exact:true}).locator('footer').getByRole('button',{name:'关闭',exact:true}).click();
      await page.getByRole('tab',{name:/AI视频/}).click();
      await page.getByText('部分成片已保存，任务失败',{exact:true}).first().waitFor();
      const hiddenRows=(await query(`SELECT count(*)::int AS n FROM resource_user_state us JOIN resource_items r ON r.id=us.resource_id
        WHERE us.workspace_id=$1 AND us.user_id=$2 AND r.generation_task_id=$3 AND us.hidden_at IS NOT NULL`,[ws,owner,hidden]))!.rows[0].n;
      assert.equal(hiddenRows,2);assert.equal(mutations.length,4);assert.deepEqual(await baseline(),before);assert.deepEqual(errors,[]);
      results.push({width,realHandlers:true,disposableDatabase:true,noOverflow:true,readOnlyDiagnosis:true,indexRepair:true,hiddenPreserved:true,autoDismissToast:true,failureToastAutoDismiss:true,inlineFailurePreserved:true,selectionPreserved:true,storageRetry:true,before,after:await baseline(),errors});
      console.log('PASS archive health browser '+width);
    }catch(error){
      await page.screenshot({path:fileURLToPath(new URL('failure-'+width+'.png',output)),fullPage:true});
      await writeFile(new URL('failure-'+width+'.json',output),JSON.stringify({width,requests,errors,text:await page.locator('body').innerText()},null,2));
      throw error;
    }finally{await context.close();}
  }
  await writeFile(new URL('browser-report.json',output),JSON.stringify({media:'local cover fixture bytes and stubbed HEAD; no real storage or AI providers',results},null,2));
}finally{S3CompatibleStorage.prototype.inspectObject=inspectObject;await browser.close();await app.close();await dispose();}

