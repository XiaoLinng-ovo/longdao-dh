import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {execFileSync} from 'node:child_process';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage, S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { archiveAsset, archiveCompletedGeneration } from '../apps/server/src/modules/resource-center-service.ts';
import { previewResourceBackfill } from '../apps/server/src/modules/resource-center-backfill.ts';
import { archiveGenerationOrDefer, repairResourceGenerationEvent, retryResourceGenerationIndexes } from '../apps/server/src/modules/resource-center-recovery.ts';
import { processOutboxDispatchJob } from '../apps/server/src/workers/outbox-dispatch.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('resource center phase one: ownership, provenance, permissions and read-only queries',{
  skip:!process.env.DATABASE_URL,timeout:120000,
},async t=>{
  const dispose=await billingTestDatabase();
  const workspace=randomUUID(),otherWorkspace=randomUUID(),publisher=randomUUID(),org=randomUUID();
  const owner=randomUUID(),peer=randomUUID(),outsider=randomUUID(),reviewer=randomUUID();
  const originalPublisher=process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID=publisher;
  const storage=getObjectStorage(),storageMethods=S3CompatibleStorage.prototype;
  const original={isConfigured:storageMethods.isConfigured,checkObject:storageMethods.checkObject,headObject:storageMethods.headObject,
    putObject:storageMethods.putObject,deleteObject:storageMethods.deleteObject,ensureBucket:storageMethods.ensureBucket,readObject:storageMethods.readObject};
  let storageCalls=0;
  const videoBytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=1:d=1','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:30000,maxBuffer:1024*1024});
  storageMethods.isConfigured=()=>true;
  storageMethods.checkObject=async()=>{storageCalls++;return true;};
  storageMethods.headObject=async()=>{storageCalls++;return true;};
  storageMethods.readObject=async()=>{storageCalls++;return videoBytes;};
  storageMethods.ensureBucket=async()=>storage.defaultBucket;
  storageMethods.putObject=async input=>{storageCalls++;return {bucket:storage.defaultBucket,objectKey:input.objectKey,byteSize:input.body.length};};
  storageMethods.deleteObject=async()=>true;
  const app=buildApp();app.log.level='silent';
  const tokens=new Map<string,string>();
  const headers=(user=owner)=>({authorization:'Bearer '+tokens.get(user)});
  const request=async(method:'GET'|'POST'|'PUT'|'DELETE',url:string,user=owner,payload?:unknown,status=200)=>{
    const response=await app.inject({method,url,headers:headers(user),...(payload!==undefined?{payload}:{})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  const items=(user=owner,suffix='')=>request('GET','/api/v1/resource-center/items'+suffix,user);
  const createAsset=async(type='image',extra:Record<string,unknown>={})=>request('POST','/api/v1/assets',owner,{
    bucket:storage.defaultBucket,objectKey:workspace+'/uploads/'+randomUUID(),assetType:type,
    mimeType:type==='video'?'video/mp4':type==='thumbnail'?'image/jpeg':'image/png',byteSize:type==='video'?videoBytes.length:123,...extra,
  },201);
  let image:any,video:any,material:any,imageResource:string,videoResource:string;
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Resource library fixtures']);
    for(const id of [workspace,otherWorkspace,publisher]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'Resource library']);
    for(const [user,scope,role] of [[owner,workspace,'platform_admin'],[peer,workspace,'platform_admin'],
      [outsider,otherWorkspace,'platform_admin'],[reviewer,workspace,'reviewer']]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@test.invalid','Library user']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[user,scope,role]);
      if(role==='platform_admin')await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[user]);
      tokens.set(user,(await createSession(user,scope)).token);
    }

    await t.test('requires authentication and starts with personal empty counts',async()=>{
      assert.equal((await app.inject({method:'GET',url:'/api/v1/resource-center/items'})).statusCode,401);
      assert.equal((await items()).total,0);
      assert.deepEqual((await request('GET','/api/v1/resource-center/summary')).categories,{image:0,video:0,'ai-video':0});
    });
    await t.test('uploads archive transactionally and legacy manual saving remains idempotent',async()=>{
      image=await createAsset();imageResource=image.resourceCenter.itemId;
      assert.equal(image.resourceCenter.saved,true);
      const save=await request('POST','/api/v1/assets/'+image.id+'/resource-center',owner,{title:'我的商品图'});
      assert.equal(save.metadata.resourceCenterSaved,true);assert.equal(save.metadata.resourceCenterTitle,'我的商品图');
      assert.equal(save.resourceCenter.itemId,imageResource);
      await Promise.all(Array.from({length:4},()=>request('POST','/api/v1/assets/'+image.id+'/resource-center',owner,{title:'我的商品图'})));
      const list=await items();assert.equal(list.total,1);assert.equal(list.items[0].title,'我的商品图');
      assert.deepEqual(list.items[0].sources.map((s:any)=>s.type).sort(),['manual','upload']);
      assert.equal(Number((await query('SELECT count(*) FROM assets WHERE id=$1',[image.id]))!.rows[0].count),1);
    });
    await t.test('private entries and names do not leak to peers or other workspaces',async()=>{
      for(const user of [peer,outsider,reviewer]) {
        assert.equal((await items(user)).total,0);
        await request('GET','/api/v1/resource-center/items/'+imageResource,user,undefined,404);
        assert.equal((await request('GET','/api/v1/resource-center/summary',user)).total,0);
      }
      await request('POST','/api/v1/assets/'+image.id+'/resource-center',peer,{title:'另一位用户的名字'});
      assert.equal((await items()).items[0].title,'我的商品图');
      assert.equal((await items(peer)).items[0].title,'另一位用户的名字');
      await request('POST','/api/v1/assets/'+image.id+'/resource-center',reviewer,{},403);
      await request('POST','/api/v1/assets/'+image.id+'/resource-center',outsider,{},404);
    });
    await t.test('excludes covers, audio and derived images from the main gallery',async()=>{
      const before=(await items()).total;
      for(const [type,extra] of [['thumbnail',{}],['audio',{mimeType:'audio/mpeg'}],['image',{sourceAssetId:image.id}]] as const) {
        const asset=await createAsset(type,extra);assert.equal(asset.resourceCenter.saved,false);
      }
      assert.equal((await items()).total,before);
    });
    await t.test('uploaded video and repeated favorites are one item; cancellation retains other reasons',async()=>{
      video=await createAsset('video');videoResource=video.resourceCenter.itemId;
      material=await request('POST','/api/v1/video-materials',owner,{assetId:video.id,title:'上传视频，无商品'},201);
      assert.equal(material.productId,null);assert.equal(material.resourceCenter.itemId,videoResource);
      for(let i=0;i<2;i++) {
        const favorite=await request('PUT','/api/v1/video-favorites/'+material.id);
        assert.equal(favorite.resourceCenter.itemId,videoResource);
      }
      const before=await items(owner,'?category=video');assert.equal(before.total,1);
      assert.equal(before.items[0].favorite,true);assert.equal(before.items[0].title,'上传视频，无商品');
      await request('DELETE','/api/v1/video-favorites/'+material.id);
      const after=await items(owner,'?category=video');assert.equal(after.total,1);assert.equal(after.items[0].favorite,false);
      assert.deepEqual(after.items[0].sources.map((s:any)=>s.type),['upload']);
      await request('PUT','/api/v1/video-favorites/'+material.id,peer);
      assert.equal((await items(peer,'?category=video')).total,1);
      await request('DELETE','/api/v1/video-favorites/'+material.id,peer);
      assert.equal((await items(peer,'?category=video')).total,0);
      assert.equal(Number((await query('SELECT count(*) FROM assets WHERE id=$1',[video.id]))!.rows[0].count),1);
    });
    await t.test('projects protected cover routes without treating thumbnails as resources',async()=>{
      const thumbnail=await createAsset('thumbnail',{sourceAssetId:video.id});
      const imageDetail=await request('GET','/api/v1/resource-center/items/'+imageResource);
      assert.equal(imageDetail.coverUrl,'/api/v1/assets/'+image.id+'/content');
      const videoDetail=await request('GET','/api/v1/resource-center/items/'+videoResource);
      assert.equal(videoDetail.coverUrl,'/api/v1/resource-center/items/'+videoResource+'/cover');
      assert.equal(videoDetail.coverAssetId,undefined);
      await query("UPDATE assets SET status='rejected' WHERE id=$1",[thumbnail.id]);
      const fallback=await request('GET','/api/v1/resource-center/items/'+videoResource);
      assert.equal(fallback.coverUrl,'/api/v1/resource-center/items/'+videoResource+'/cover');
      await request('GET','/api/v1/resource-center/items/'+videoResource,outsider,undefined,404);
    });
    await t.test('a link-only favorite is pending and GET requests do not access storage or create jobs',async()=>{
      const id=randomUUID();
      await query("INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'仅外链素材','pending',$3::jsonb)",[id,workspace,JSON.stringify({requiresIngest:true,downloadStatus:'link_only',sourceUrl:'https://example.invalid/video'})]);
      const favorite=await request('PUT','/api/v1/video-favorites/'+id);
      const calls=storageCalls;
      const jobsBefore=(await query('SELECT count(*) FROM video_download_batches'))!.rows[0].count;
      const detail=await request('GET','/api/v1/resource-center/items/'+favorite.resourceCenter.itemId);
      assert.equal(detail.status,'pending');assert.equal(detail.assetId,null);assert.equal(detail.permittedActions.preview,false);
      await items();await request('GET','/api/v1/resource-center/summary');
      assert.equal(storageCalls,calls);
      assert.equal((await query('SELECT count(*) FROM video_download_batches'))!.rows[0].count,jobsBefore);
      await request('DELETE','/api/v1/video-favorites/'+id);
      await request('GET','/api/v1/resource-center/items/'+favorite.resourceCenter.itemId,owner,undefined,404);
    });
    await t.test('shared catalogue access is rechecked for lists, counts and details',async()=>{
      const product=randomUUID(),id=randomUUID();
      await query("INSERT INTO products(id,workspace_id,title,external_platform,external_id,metadata) VALUES($1,$2,'共享商品','doubao_search',$3,$4::jsonb)",[product,publisher,randomUUID(),JSON.stringify({collectionFormat:'buyin-csv-v1'})]);
      await query("INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,'共享外链','pending',$4::jsonb)",[id,publisher,product,JSON.stringify({collectionFormat:'buyin-csv-v1',downloadStatus:'link_only',sourceUrl:'https://example.invalid/shared'})]);
      const a=await request('PUT','/api/v1/video-favorites/'+id);
      const b=await request('PUT','/api/v1/video-favorites/'+id,outsider);
      assert.notEqual(a.resourceCenter.itemId,b.resourceCenter.itemId);
      const total=(await items()).total;
      await query('UPDATE video_materials SET metadata=metadata || $2::jsonb WHERE id=$1',[id,JSON.stringify({archivedAt:'fixture'})]);
      assert.equal((await items()).total,total-1);
      await request('GET','/api/v1/resource-center/items/'+a.resourceCenter.itemId,owner,undefined,404);
      assert.equal((await request('GET','/api/v1/resource-center/summary',outsider)).total,0);
      await query("UPDATE video_materials SET metadata=metadata-'archivedAt' WHERE id=$1",[id]);
      await query("INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources',$2::jsonb)",[workspace,JSON.stringify({selectionCollectionResetAt:'fixture'})]);
      await request('GET','/api/v1/resource-center/items/'+a.resourceCenter.itemId,owner,undefined,404);
      await request('PUT','/api/v1/video-favorites/'+id,owner,undefined,404);
      await query("DELETE FROM workspace_settings WHERE workspace_id=$1 AND section='data-sources'",[workspace]);
      assert.equal((await items()).total,total);
      await request('DELETE','/api/v1/video-favorites/'+id);
    });
    await t.test('a shared original and its verified workspace reference share one resource identity',async()=>{
      const product=randomUUID(),sourceAsset=randomUUID(),localAsset=randomUUID(),source=randomUUID(),local=randomUUID();
      const key='shared-reference/'+randomUUID();
      await query("INSERT INTO products(id,workspace_id,title,external_platform,external_id,metadata) VALUES($1,$2,'共享可播放商品','doubao_search',$3,$4::jsonb)",[product,publisher,randomUUID(),JSON.stringify({collectionFormat:'buyin-csv-v1'})]);
      for(const [id,scope] of [[sourceAsset,publisher],[localAsset,workspace]]) await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',100,'ready')",[id,scope,key]);
      await query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,metadata) VALUES($1,$2,$3,$4,'共享可播放视频',$5::jsonb)",[source,publisher,product,sourceAsset,JSON.stringify({collectionFormat:'buyin-csv-v1'})]);
      await query("INSERT INTO video_materials(id,workspace_id,asset_id,title,metadata) VALUES($1,$2,$3,'本空间共享引用',$4::jsonb)",[local,workspace,localAsset,JSON.stringify({storageReuse:'shared_reference',sharedMaterialId:source})]);
      const a=await request('PUT','/api/v1/video-favorites/'+source);
      const b=await request('PUT','/api/v1/video-favorites/'+local);
      assert.equal(a.resourceCenter.itemId,b.resourceCenter.itemId);
      const detail=await request('GET','/api/v1/resource-center/items/'+a.resourceCenter.itemId);
      assert.equal(detail.assetId,localAsset);assert.equal(detail.status,'ready');assert.equal(detail.sources.length,2);
      await request('DELETE','/api/v1/video-favorites/'+source);
      assert.equal((await request('GET','/api/v1/resource-center/items/'+a.resourceCenter.itemId)).sources.length,1);
      await request('DELETE','/api/v1/video-favorites/'+local);
      await request('GET','/api/v1/resource-center/items/'+a.resourceCenter.itemId,owner,undefined,404);
    });
    await t.test('only final task output videos archive; different versions and variants survive repeated sync',async()=>{
      const task=randomUUID(),analysis=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,'batch-fission','succeeded',$3,$4),($5,$2,'storyboard','succeeded',$6,$4)",[task,workspace,randomUUID(),owner,analysis,randomUUID()]);
      const outputs=[randomUUID(),randomUUID(),randomUUID()],still=randomUUID();
      for(const [i,id] of outputs.entries()) await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',50,'ready',$4::jsonb)",[id,workspace,id,JSON.stringify({variantIndex:i<2?i+1:1,renderMode:i===1?'source-remix':'ai-original'})]);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'image','image/png',50,'ready')",[still,workspace,still]);
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,1,$3::uuid[]),($1,$2,2,$4::uuid[]),($1,$5,1,$6::uuid[])',[workspace,task,[outputs[0],outputs[1],still],[outputs[2]],analysis,[still]]);
      await withTransaction(async client=>{
        assert.equal((await archiveCompletedGeneration(client,workspace,task)).length,3);
        assert.equal((await archiveCompletedGeneration(client,workspace,task)).length,3);
        assert.equal((await archiveCompletedGeneration(client,workspace,analysis)).length,0);
      });
      const list=await items(owner,'?category=ai-video');assert.equal(list.total,3);
      assert.equal(new Set(list.items.map((i:any)=>i.assetId)).size,3);
      assert.ok(list.items.every((i:any)=>i.generationTaskId===task && i.permittedActions.openWorkspace));
      assert.ok(list.items.some((i:any)=>i.subtype==='source-remix'));
      const shared=await items(peer,'?category=ai-video');
      assert.equal(shared.total,3);
      assert.ok(shared.items.every((item:any)=>item.generationTaskId===null && !item.permittedActions.openWorkspace));
      // Another user's deliberate save may use the video, but must not expose a private task link.
      const peerSave=await request('POST','/api/v1/assets/'+outputs[0]+'/resource-center',peer,{});
      const peerDetail=await request('GET','/api/v1/resource-center/items/'+peerSave.resourceCenter.itemId,peer);
      assert.equal(peerDetail.generationTaskId,null);assert.equal(peerDetail.permittedActions.openWorkspace,false);
    });
    await t.test('pagination keeps microsecond precision and filtered totals match the summary',async()=>{
      await query("UPDATE resource_item_sources SET created_at='2026-11-19 00:00:00.123456+00' WHERE workspace_id=$1 AND user_id=$2",[workspace,owner]);
      const all=await items();const seen=new Set<string>();let cursor:string|null=null;
      do {
        const page=await items(owner,'?pageSize=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
        assert.equal(page.total,all.total);
        for(const item of page.items) {assert.ok(!seen.has(item.id));seen.add(item.id);}
        cursor=page.pageInfo.nextCursor;
      } while(cursor);
      assert.equal(seen.size,all.total);
      const summary=await request('GET','/api/v1/resource-center/summary');assert.equal(summary.total,all.total);
      for(const category of ['image','video','ai-video']) assert.equal((await items(owner,'?category='+category)).total,summary.categories[category]);
      assert.equal((await items(owner,'?q='+encodeURIComponent('我的商品图'))).total,1);
      await request('GET','/api/v1/resource-center/items?cursor=broken',owner,undefined,400);
      await request('GET','/api/v1/resource-center/items?from=2026-11-20T00:00:00Z&to=2026-11-19T00:00:00Z',owner,undefined,400);
    });
    await t.test('background resync and dry-run do not revive hidden entries or write data',async()=>{
      await query('UPDATE resource_user_state SET hidden_at=now() WHERE workspace_id=$1 AND user_id=$2 AND resource_id=$3',[workspace,owner,imageResource]);
      await withTransaction(client=>archiveAsset(client,{workspaceId:workspace,userId:owner,type:'upload',sourceId:image.id},image.id));
      await request('GET','/api/v1/resource-center/items/'+imageResource,owner,undefined,404);
      const before=(await query('SELECT count(*) FROM resource_item_sources'))!.rows[0].count;
      const report=await withTransaction(async client=>{
        await client.query('SET TRANSACTION READ ONLY');return previewResourceBackfill(client,workspace);
      });
      assert.equal(report.mode,'dry-run');assert.equal(report.writes,0);assert.ok(report.sources.some(s=>s.source==='generation'));
      assert.equal((await query('SELECT count(*) FROM resource_item_sources'))!.rows[0].count,before);
      await request('GET','/api/v1/resource-center/items/'+imageResource,owner,undefined,404);
      await request('POST','/api/v1/assets/'+image.id+'/resource-center',owner,{});
      await request('GET','/api/v1/resource-center/items/'+imageResource);
    });
    await t.test('completed videos survive an index outage and repair never reruns generation or storage',async()=>{
      const task=randomUUID(),asset=randomUUID();
      await query("CREATE FUNCTION reject_generation_index() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture index outage'; END $$");
      await query('CREATE TRIGGER reject_generation_index BEFORE INSERT ON resource_item_sources FOR EACH ROW EXECUTE FUNCTION reject_generation_index()');
      try {
        await withTransaction(async client=>{
          await client.query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,'product-video','succeeded',$3,$4)",[task,workspace,randomUUID(),owner]);
          await client.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',100,'ready')",[asset,workspace,asset]);
          await client.query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,1,$3::uuid[])',[workspace,task,[asset]]);
          assert.equal((await archiveGenerationOrDefer(client,workspace,task)).pending,true);
        });
        assert.equal((await query('SELECT 1 FROM assets WHERE id=$1',[asset]))!.rowCount,1);
        assert.equal((await query('SELECT 1 FROM resource_items WHERE asset_id=$1',[asset]))!.rowCount,0);
        const failed=await retryResourceGenerationIndexes();assert.equal(failed.repaired,0);
        const event=(await query("SELECT id,status,attempts FROM outbox_events WHERE workspace_id=$1 AND topic='resource-center'",[workspace]))!.rows[0];
        assert.equal(event.status,'failed');assert.equal(event.attempts,1);
        assert.equal(await repairResourceGenerationEvent(workspace,event.id),'deferred');
        const dispatched=await processOutboxDispatchJob({data:{workspaceId:workspace,eventId:event.id},log:async()=>undefined,updateProgress:async()=>undefined} as never);
        assert.equal(dispatched.action,'deferred');
        const unchanged=(await query('SELECT status,attempts FROM outbox_events WHERE id=$1',[event.id]))!.rows[0];
        assert.equal(unchanged.status,'failed');assert.equal(unchanged.attempts,1);
      } finally {await query('DROP TRIGGER reject_generation_index ON resource_item_sources');await query('DROP FUNCTION reject_generation_index()');}
      const calls=storageCalls;
      await query("UPDATE outbox_events SET available_at=now() WHERE workspace_id=$1 AND topic='resource-center'",[workspace]);
      const repairs=await Promise.all([retryResourceGenerationIndexes(),retryResourceGenerationIndexes()]);
      assert.equal(repairs.reduce((sum,result)=>sum+result.repaired,0),1);
      assert.equal((await retryResourceGenerationIndexes()).scanned,0);
      assert.equal((await query("SELECT 1 FROM outbox_events WHERE workspace_id=$1 AND topic='resource-center' AND status='published'",[workspace]))!.rowCount,1);
      assert.equal((await query('SELECT 1 FROM generation_versions WHERE task_id=$1',[task]))!.rowCount,1);
      assert.equal((await query('SELECT 1 FROM resource_items WHERE asset_id=$1',[asset]))!.rowCount,1);
      assert.equal(storageCalls,calls);
    });
    await t.test('permanent index failures stop at five attempts and remain terminal on queue replay',async()=>{
      const event=randomUUID();
      await query("INSERT INTO outbox_events(id,workspace_id,topic,event_type,payload) VALUES($1,$2,'resource-center','resource-center.generation-index.requested',$3::jsonb)",[event,workspace,JSON.stringify({taskId:'invalid'})]);
      for(let attempt=1;attempt<=5;attempt++) {
        await query('UPDATE outbox_events SET available_at=now() WHERE id=$1',[event]);
        assert.equal(await repairResourceGenerationEvent(workspace,event),attempt===5?'dead':'failed');
      }
      assert.equal((await retryResourceGenerationIndexes()).scanned,0);
      const replay=await processOutboxDispatchJob({data:{workspaceId:workspace,eventId:event},log:async()=>undefined,updateProgress:async()=>undefined} as never);
      assert.equal(replay.action,'dead');
      const row=(await query('SELECT status,attempts,last_error FROM outbox_events WHERE id=$1',[event]))!.rows[0];
      assert.equal(row.status,'dead');assert.equal(row.attempts,5);
      assert.equal(row.last_error,'RESOURCE_INDEX_FAILED:INDEX_ERROR');
    });
    await t.test('an archive failure rolls back the original favorite operation',async()=>{
      const id=randomUUID();await query("INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'Rollback fixture','pending',$3::jsonb)",[id,workspace,JSON.stringify({downloadStatus:'link_only',sourceUrl:'https://example.invalid/rollback'})]);
      await query("CREATE FUNCTION reject_library_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture archive failure'; END $$");
      await query('CREATE TRIGGER reject_library_source BEFORE INSERT ON resource_item_sources FOR EACH ROW EXECUTE FUNCTION reject_library_source()');
      try {
        await request('PUT','/api/v1/video-favorites/'+id,owner,undefined,500);
        assert.equal((await query('SELECT 1 FROM video_favorites WHERE material_id=$1',[id]))!.rowCount,0);
        assert.equal((await query('SELECT 1 FROM resource_items WHERE material_id=$1',[id]))!.rowCount,0);
      } finally {await query('DROP TRIGGER reject_library_source ON resource_item_sources');await query('DROP FUNCTION reject_library_source()');}
    });
  } finally {
    await app.close();Object.assign(storageMethods,original);
    if(originalPublisher===undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
    else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID=originalPublisher;
    await dispose();
  }
});
