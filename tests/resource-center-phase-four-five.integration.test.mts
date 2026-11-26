import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdir,writeFile } from 'node:fs/promises';
import { buildApp } from '../apps/server/src/app.ts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { archiveAsset,archiveCompletedGeneration } from '../apps/server/src/modules/resource-center-service.ts';
import { legacyGenerationPlaceholder as archiveGenerationTask } from './resource-legacy-fixture.mts';
import { applyResourceBackfill,previewResourceBackfill } from '../apps/server/src/modules/resource-center-backfill.ts';
import { resourceProjection } from '../apps/server/src/modules/resource-center.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('resource center phase four/five: tasks, management, backfill and 10k query plans',{skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const workspace=randomUUID(),org=randomUUID(),owner=randomUUID(),peer=randomUUID(),reviewer=randomUUID(),foreign=randomUUID();
  const tokens=new Map<string,string>();
  const api=async(method:string,path:string,body?:unknown,user=owner,status=200)=>{
    const response=await app.inject({method:method as 'GET',url:'/api/v1/resource-center/'+path,headers:{authorization:'Bearer '+tokens.get(user),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{payload:JSON.stringify(body)})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  const asset=async(type='video',metadata={})=>{
    const id=randomUUID();await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
      VALUES($1::uuid,$2,'fixture',$1::text,$3,$4,100,'ready',$5)`,[id,workspace,type,type==='image'?'image/png':type==='audio'?'audio/mpeg':'video/mp4',metadata]);return id;
  };
  const task=async(status='queued',type='product-video')=>{
    const id=randomUUID();await query(`INSERT INTO generation_tasks(id,workspace_id,task_type,status,created_by,idempotency_key,parameters) VALUES($1::uuid,$2,$3,$4,$5,$1::text,'{"renderMode":"ai-original"}')`,[id,workspace,type,status,owner]);return id;
  };
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Resource QA']);
    for(const id of [workspace,foreign])await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'Resource QA']);
    for(const [id,role] of [[owner,'brand_operator'],[peer,'brand_operator'],[reviewer,'reviewer']]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@fixture.invalid','QA']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,workspace,role]);tokens.set(id,(await createSession(id,workspace)).token);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,owner]);
    let taskId:string,resourceId:string,final:string;
    await t.test('legacy placeholders never enter resource endpoints; active tasks are discovered independently',async()=>{
      taskId=await task();resourceId=(await withTransaction(c=>archiveGenerationTask(c,workspace,taskId)))!;
      const internal=await task('queued','storyboard');assert.equal(await withTransaction(c=>archiveGenerationTask(c,workspace,internal)),undefined);
      await api('GET','items/'+resourceId,undefined,owner,404);
      assert.equal((await api('GET','items?category=ai-video')).total,0);
      assert.deepEqual((await api('GET','active-generations')).items,[{id:taskId}]);
      await query(`UPDATE generation_tasks SET status='running',progress=42,provider_result='{"metadata":{"progressInfo":{"kind":"indeterminate","stage":"正在生成"}}}' WHERE id=$1`,[taskId]);
      assert.equal((await api('GET','generation/'+taskId)).progress,42);
      await api('GET','items/'+resourceId,undefined,peer,404);await api('GET','generation/'+taskId,undefined,peer,404);
    });
    await t.test('partial outputs from failed/cancelled tasks survive sync; version differs from variant',async()=>{
      final=await asset('video',{variantIndex:2,renderMode:'ai-original'});const audio=await asset('audio');
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,3,$3)',[workspace,taskId,[final,audio]]);
      await query(`UPDATE generation_tasks SET status='failed',error_message='供应商失败' WHERE id=$1`,[taskId]);
      const ids=await withTransaction(c=>archiveCompletedGeneration(c,workspace,taskId));assert.equal(ids.length,1);resourceId=ids[0];
      const item=await api('GET','items/'+resourceId);assert.equal(item.status,'ready');assert.equal(item.taskStatus,'failed');assert.equal(item.variantIndex,2);assert.equal(item.generationVersion,3);
      assert.equal((await api('GET','items?category=ai-video')).total,1);
      assert.deepEqual(await withTransaction(c=>archiveCompletedGeneration(c,workspace,taskId)),ids);
      await query(`UPDATE generation_tasks SET status='cancelled' WHERE id=$1`,[taskId]);
      assert.equal((await api('GET','items/'+resourceId)).status,'ready');
      const cancelled=await task('cancelled');const placeholder=await withTransaction(c=>archiveGenerationTask(c,workspace,cancelled));
      await api('GET','items/'+placeholder,undefined,owner,404);
    });
    await t.test('deleted or foreign-owned workbenches fall back to the owned task detail',async()=>{
      const batch=randomUUID(),item=randomUUID(),material=randomUUID();
      await query(`INSERT INTO video_materials(id,workspace_id,title,asset_id) VALUES($1,$2,'原视频',$3)`,[material,workspace,final]);
      await query(`INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key) VALUES($1::uuid,$2,$3,$1::text,'qa')`,[batch,workspace,owner]);
      await query('INSERT INTO fission_batch_items(id,batch_id,workspace_id,source_video_id,position) VALUES($1,$2,$3,$4,0)',[item,batch,workspace,material]);
      await query(`INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision) VALUES($1,$2,$3,$4,'generate',2,3)`,[taskId,batch,item,workspace]);
      assert.equal((await api('GET','items/'+resourceId)).workspaceUrl,'/content-fission/batches/'+batch+'?itemId='+item+'&taskId='+taskId);
      await query('UPDATE fission_batches SET created_by=$2 WHERE id=$1',[batch,peer]);
      assert.equal((await api('GET','items/'+resourceId)).batchId,null);
      await query('UPDATE fission_batches SET created_by=$2,deleted_at=now() WHERE id=$1',[batch,owner]);
      const record=await api('GET','items/'+resourceId);
      assert.equal(record.workspaceUrl,'/generation-tasks?taskId='+taskId);assert.equal(record.batchId,null);
    });
    await t.test('rename and bulk management are personal, bounded and partially successful; background sync never restores',async()=>{
      await api('PATCH','items/'+resourceId,{title:'我的成片'});assert.equal((await api('GET','items/'+resourceId)).title,'我的成片');
      // Final videos are enterprise-shared; peers can set their own names, not the creator's state.
      await api('PATCH','items/'+resourceId,{title:'同事的个人名称'},peer);
      assert.equal((await api('GET','items/'+resourceId)).title,'我的成片');
      await api('POST','manage',{ids:[resourceId],action:'hide'},reviewer,403);
      const missing=randomUUID(),result=await api('POST','manage',{ids:[resourceId,missing],action:'hide'});
      assert.deepEqual(result.succeeded,[resourceId]);assert.deepEqual(result.failed,[{id:missing,code:'RESOURCE_NOT_FOUND'}]);
      await withTransaction(c=>archiveCompletedGeneration(c,workspace,taskId));await api('GET','items/'+resourceId,undefined,owner,404);
      assert.equal((await api('GET','items?visibility=hidden')).total,1);assert.equal((await api('GET','items/'+resourceId+'?visibility=hidden')).title,'我的成片');
      assert.deepEqual((await api('POST','asset-status',{ids:[final]})).savedAssetIds,[]);
      await api('POST','manage',{ids:[resourceId],action:'restore'});assert.deepEqual((await api('POST','asset-status',{ids:[final]})).savedAssetIds,[final]);
      await api('POST','manage',{ids:[resourceId,resourceId],action:'hide'},owner,400);
    });
    await t.test('hiding an active task also hides outputs first archived afterwards',async()=>{
      const id=await task(),placeholder=await withTransaction(c=>archiveGenerationTask(c,workspace,id));
      await query('INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at) VALUES($1,$2,$3,now())',[workspace,owner,placeholder]);const output=await asset();
      await query('UPDATE generation_tasks SET output_asset_id=$2 WHERE id=$1',[id,output]);
      const [rid]=await withTransaction(c=>archiveCompletedGeneration(c,workspace,id));await api('GET','items/'+rid,undefined,owner,404);
      await api('POST','manage',{ids:[rid],action:'restore'});await withTransaction(c=>archiveCompletedGeneration(c,workspace,id));
      assert.equal((await api('GET','items/'+rid)).assetId,output);
    });
    await t.test('scoped historical apply is checkpointed, repeatable, ownership-proven and marks missing snapshot data',async()=>{
      const historical=await asset('image'),unknown=await asset('image'),product=randomUUID(),snapshot=randomUUID(),material=randomUUID();
      await query(`INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result) VALUES($1,$2,'asset.create','asset',$3,'historical','success')`,[workspace,owner,historical]);
      await query(`INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'历史视频','pending','{"sourceUrl":"https://example.invalid/history","downloadStatus":"link_only","requiresIngest":true}')`,[material,workspace]);
      await query('INSERT INTO video_likes(workspace_id,user_id,material_id) VALUES($1,$2,$3)',[workspace,owner,material]);
      await query(`INSERT INTO products(id,workspace_id,title) VALUES($1,$2,'当前商品名不能冒充历史')`,[product,workspace]);
      await query(`INSERT INTO selection_snapshots(id,workspace_id,created_by,name,product_ids,filters) VALUES($1,$2,$3,'旧快照',$4,'{}')`,[snapshot,workspace,owner,[product]]);
      const preview=await withTransaction(c=>previewResourceBackfill(c,workspace));assert.equal(preview.writes,0);assert.ok(preview.unknownOwnerAssets>=1);assert.ok(preview.sources.some(row=>row.source==='like'));
      const run=async()=>{let after='',sources=0,missing=0,iterations=0;do{const report=await withTransaction(c=>applyResourceBackfill(c,workspace,2,after));assert.ok(report.scanned<=2);sources+=report.addedSources;missing+=report.missingSnapshotItems;after=report.nextCursor??'';assert.ok(++iterations<100);}while(after);return {sources,missing};};
      assert.ok(preview.sources.some(row=>row.missingSources>0));
      const first=await run();assert.ok(first.sources>=2);assert.equal(first.missing,1);assert.deepEqual(await run(),{sources:0,missing:0});
      const reconciled=await withTransaction(c=>previewResourceBackfill(c,workspace));
      assert.ok(reconciled.sources.every(row=>row.missingSources===0&&row.indexedSources===row.count));
      const rows=(await query('SELECT asset_id FROM resource_items WHERE asset_id=ANY($1::uuid[])',[[historical,unknown]]))!.rows;assert.deepEqual(rows.map(row=>row.asset_id),[historical]);
      const frozen=(await query('SELECT * FROM selection_snapshot_items WHERE snapshot_id=$1',[snapshot]))!.rows[0];assert.equal(frozen.archive_status,'missing');assert.equal(frozen.product_snapshot.historicalDataUnavailable,true);assert.equal(frozen.product_snapshot.imageSourceUrl,null);assert.notEqual(frozen.product_snapshot.title,'当前商品名不能冒充历史');
      assert.ok((await api('GET','items?category=image')).items.some((item:any)=>item.sources.some((source:any)=>source.context.historicalBackfill)));
      assert.equal((await query('SELECT count(*)::int AS count FROM billing_ledger'))!.rows[0].count,0);
    });
    await t.test('10k index rows use bounded server pages and produce an inspectable query plan',async()=>{
      const perfUser=randomUUID();await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[perfUser,perfUser+'@fixture.invalid','Performance']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[perfUser,workspace,'brand_operator']);tokens.set(perfUser,(await createSession(perfUser,workspace)).token);
      await query(`WITH new_assets AS (INSERT INTO assets(workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
        SELECT $1,'fixture','perf/'||g,'image','image/png',100,'ready' FROM generate_series(1,10000) g RETURNING id),
        new_resources AS (INSERT INTO resource_items(workspace_id,canonical_key,category,title,asset_id)
        SELECT $1,'asset:'||id,'image','性能测试图片',id FROM new_assets RETURNING id,asset_id)
        INSERT INTO resource_item_sources(workspace_id,user_id,resource_id,source_type,source_id,created_at)
        SELECT $1,$2,id,'upload',asset_id,'2026-11-19T00:00:00Z'::timestamptz FROM new_resources`,[workspace,perfUser]);
      await query('ANALYZE resource_items');await query('ANALYZE resource_item_sources');await query('ANALYZE assets');
      const started=performance.now(),first=await api('GET','items?category=image&pageSize=24',undefined,perfUser),elapsed=performance.now()-started;
      assert.equal(first.total,10000);assert.equal(first.items.length,24);assert.ok(first.pageInfo.nextCursor);
      assert.ok(elapsed<10000,'10k first page must avoid repeated grouped-source rescans; got '+elapsed+'ms');
      const next=await api('GET','items?category=image&pageSize=24&cursor='+encodeURIComponent(first.pageInfo.nextCursor),undefined,perfUser);
      assert.equal(next.items.length,24);assert.equal(new Set([...first.items,...next.items].map((row:any)=>row.id)).size,48);
      const plan=await query('EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) '+resourceProjection+` SELECT * FROM visible WHERE "hiddenAt" IS NULL AND category='image' ORDER BY "savedAt" DESC,id DESC LIMIT 25`,[workspace,perfUser,null]);
      const countPlan=await query('EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) '+resourceProjection+` SELECT count(*)::int AS total FROM visible WHERE category='image' AND "hiddenAt" IS NULL`,[workspace,perfUser,null]);
      const report={fixture:'disposable database, 10000 personal images',httpFirstPageMs:elapsed,total:10000,pageSize:24,disjointPages:true,plan:plan!.rows[0]['QUERY PLAN'],countPlan:countPlan!.rows[0]['QUERY PLAN']};
      await mkdir(new URL('../artifacts/resource-center-phase-four-five/',import.meta.url),{recursive:true});
      await writeFile(new URL('../artifacts/resource-center-phase-four-five/performance.json',import.meta.url),JSON.stringify(report,null,2));
      console.log('RESOURCE_PERFORMANCE',JSON.stringify({httpFirstPageMs:elapsed,planExecutionMs:report.plan[0]['Execution Time'],countExecutionMs:report.countPlan[0]['Execution Time']}));
    });
  }finally{await app.close();await dispose();}
});

