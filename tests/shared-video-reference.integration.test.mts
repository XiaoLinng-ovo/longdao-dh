import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { buildApp } from '../apps/server/src/app.js';
import { createDownloadBatch, getDownloadBatch, resumeDownloadBatch } from '../apps/server/src/modules/video-download-service.js';
import { processNextDirectDownload } from '../apps/server/src/workers/video-downloads.js';
import { assertVideoMaterialAvailable } from '../apps/server/src/modules/material-availability.js';

test('shared video preparation reuses one object with isolated workspace records', {skip:!process.env.DATABASE_URL,timeout:120000}, async t=>{
 const dispose=await billingTestDatabase();
 const previousShared=process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
 const previousRedis=process.env.REDIS_URL;delete process.env.REDIS_URL;
 const publisher=randomUUID(),workspace=randomUUID(),otherWorkspace=randomUUID(),privateWorkspace=randomUUID();
 const organization=randomUUID(),user=randomUUID(),product=randomUUID(),localProduct=randomUUID(),otherProduct=randomUUID(),freshProduct=randomUUID();
 const material=randomUUID(),asset=randomUUID(),cover=randomUUID(),privateMaterial=randomUUID();
 process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID=publisher;
 const bytes=Buffer.from('stored public video fixture');
 let present=true,puts=0,reads=0,deletes=0;
 t.mock.method(S3CompatibleStorage.prototype,'isConfigured',()=>true);
 t.mock.method(S3CompatibleStorage.prototype,'checkObject',async()=>present);
 t.mock.method(S3CompatibleStorage.prototype,'headObject',async()=>present);
 t.mock.method(S3CompatibleStorage.prototype,'putObject',async()=>{puts++;throw new Error('XMinioStorageFull');});
 t.mock.method(S3CompatibleStorage.prototype,'readObject',async()=>{reads++;return bytes;});
 t.mock.method(S3CompatibleStorage.prototype,'deleteObject',async()=>{deletes++;return true;});
 t.mock.method(S3CompatibleStorage.prototype,'openObject',async()=>({body:Readable.from(bytes),contentLength:bytes.length}));
 const app=buildApp();app.log.level='silent';
 let localMaterial='',localAsset='',otherMaterial='',otherAsset='';
 try{
  await query("INSERT INTO organizations(id,name) VALUES($1,'Reference test')",[organization]);
  for(const id of [publisher,workspace,otherWorkspace,privateWorkspace])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Reference test')",[id,organization]);
  await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Reference test')",[user,user+'@example.test']);
  for(const id of [publisher,workspace,otherWorkspace])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,id]);
  for(const [id,scope]of [[product,publisher],[localProduct,workspace],[otherProduct,otherWorkspace]])await query(`INSERT INTO products(id,workspace_id,external_platform,external_id,title,metadata)
   VALUES($1,$2,'doubao_search','same-product-id','Test product','{"importedFrom":"final_products.json"}')`,[id,scope]);
  await query(`INSERT INTO products(id,workspace_id,external_platform,external_id,title) VALUES($1,$2,'doubao_search','different-product-id','Test product')`,[freshProduct,privateWorkspace]);
  for(const [id,mime]of [[asset,'video/mp4'],[cover,'image/jpeg']])await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,duration_seconds,status,metadata)
   VALUES($1,$2,'test',$1::uuid::text,$3,$4,$5,20,'ready','{"mediaValidated":true}')`,[id,publisher,mime.startsWith('video')?'video':'thumbnail',mime,bytes.length]);
  await query(`INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,duration_seconds,metadata)
   VALUES($1,$2,$3,$4,'Public video',20,$5::jsonb)`,[material,publisher,product,asset,JSON.stringify({collectionFormat:'buyin-csv-v1',mediaValidated:true,coverAssetId:cover,sourceUrl:'https://www.douyin.com/video/123'})]);
  await query(`INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'Private video','pending','{"collectionFormat":"buyin-csv-v1","downloadStatus":"link_only","sourceUrl":"https://www.douyin.com/video/private"}')`,[privateMaterial,privateWorkspace]);
  const token=(await createSession(user,workspace)).token;
  const publisherToken=(await createSession(user,publisher)).token;
  const otherToken=(await createSession(user,otherWorkspace)).token;
  const call=async(method:'GET'|'POST'|'DELETE',url:string,payload?:unknown,auth=token)=>app.inject({method,url,headers:{authorization:'Bearer '+auth},...(payload?{payload}:{})});
  const create=async(key=randomUUID(),scope=workspace,pid=localProduct)=>createDownloadBatch(scope,user,key,[material],[pid],randomUUID());
  await t.test('public media exposes no foreign generation asset ID',async()=>{
   const response=await call('GET','/api/v1/video-materials');assert.equal(response.statusCode,200,response.body);
   const item=response.json().data.items[0];assert.equal(item.ingestState,'shared_ready');assert.equal(item.assetId,null);
  });
  await t.test('new associations require exact identity, validated media and an existing object',async()=>{
   await assert.rejects(create(randomUUID(),privateWorkspace,freshProduct),/唯一关联/);
   await query("UPDATE products SET external_id='same-product-id' WHERE id=$1",[freshProduct]);
   await query(`UPDATE assets SET metadata=metadata || '{"mediaValidated":false}'::jsonb WHERE id=$1`,[asset]);
   await query(`UPDATE video_materials SET metadata=metadata || '{"mediaValidated":false}'::jsonb WHERE id=$1`,[material]);
   await assert.rejects(create(randomUUID(),privateWorkspace,freshProduct),/入库校验/);
   await query(`UPDATE assets SET metadata=metadata || '{"mediaValidated":true}'::jsonb WHERE id=$1`,[asset]);
   present=false;
   await assert.rejects(create(randomUUID(),privateWorkspace,freshProduct),/文件已不存在/);
   present=true;
   assert.equal(Number((await query('SELECT count(*) FROM video_materials WHERE workspace_id=$1',[privateWorkspace]))!.rows[0].count),1);
   const list=(await call('GET','/api/v1/video-materials')).json().data;
   assert.equal(list.items[0].ingestState,'shared_ready','Asset validation evidence also marks public media ready');
  });
  await t.test('zero writes and reads; concurrent requests reuse local IDs and the same object',async()=>{
   await query("UPDATE video_materials SET review_status='pending' WHERE id=$1",[material]);
   const key=randomUUID();const id=await create(key);assert.equal(await create(key),id);
   const batch=await getDownloadBatch(workspace,user,id);assert.equal(batch.ready,true);assert.equal(batch.jobs[0].preparationMethod,'shared_reference');
   localMaterial=batch.jobs[0].materialId!;
   assert.equal((await query('SELECT review_status FROM video_materials WHERE id=$1',[localMaterial]))!.rows[0].review_status,'pending');
   const row=(await query(`SELECT a.id,a.storage_object_id AS object,a.object_key AS key FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id WHERE v.id=$1`,[localMaterial]))!.rows[0];
   localAsset=row.id;assert.notEqual(localAsset,asset);
   const original=(await query('SELECT storage_object_id AS object,object_key AS key FROM assets WHERE id=$1',[asset]))!.rows[0];assert.deepEqual({object:row.object,key:row.key},original);
   for(const bid of await Promise.all([create(),create()]))assert.equal((await getDownloadBatch(workspace,user,bid)).jobs[0].materialId,localMaterial);
   assert.equal(puts,0);assert.equal(reads,0);
   const list=(await call('GET','/api/v1/video-materials')).json().data;assert.equal(list.total,1);assert.equal(list.items[0].ingestState,'workspace_linked');
   const other=await getDownloadBatch(otherWorkspace,user,await create(randomUUID(),otherWorkspace,otherProduct));otherMaterial=other.jobs[0].materialId!;
   otherAsset=(await query('SELECT asset_id AS id FROM video_materials WHERE id=$1',[otherMaterial]))!.rows[0].id;assert.notEqual(otherAsset,localAsset);
  });
  await t.test('preview and downstream readiness work without crossing tenants',async()=>{
   const response=await call('GET','/api/v1/video-materials/'+localMaterial+'/media');assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.rawPayload,bytes);
   assert.equal((await call('GET','/api/v1/assets/'+asset+'/content')).statusCode,404);
   assert.equal((await call('GET','/api/v1/assets/'+localAsset+'/content',undefined,otherToken)).statusCode,404);
   await withTransaction(client=>assertVideoMaterialAvailable(client,workspace,localMaterial,localProduct));
   const fission=await call('POST','/api/v1/fission-batches',{sourceIds:[localMaterial],requestKey:randomUUID()});
   assert.equal(fission.statusCode,200,fission.body);
   const item=fission.json().data.items[0];assert.equal(item.sourceVideoId,localMaterial);assert.equal(item.source.available,true);assert.deepEqual(item.tasks,[]);
   await assert.rejects(createDownloadBatch(workspace,user,randomUUID(),[privateMaterial],[localProduct],randomUUID()),/唯一关联/);
   await assert.rejects(createDownloadBatch(otherWorkspace,user,randomUUID(),[material],[localProduct],randomUUID()),/当前工作空间不存在/);
  });
  await t.test('missing objects do not create successful batches',async()=>{
   const before=Number((await query('SELECT count(*) FROM video_download_batches'))!.rows[0].count);present=false;
   await assert.rejects(create(),/文件已不存在/);present=true;
   assert.equal(Number((await query('SELECT count(*) FROM video_download_batches'))!.rows[0].count),before);
  });
  await t.test('old storage-full failures retry without copying',async()=>{
   const bid=randomUUID(),jid=randomUUID();
   await query(`INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,'{"sourceIds":[],"productIds":[]}')`,[bid,workspace,user,randomUUID()]);
   await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,product_id,source_metadata,mode,status,error_message)
    VALUES($1,$2,$3,0,$4,'https://www.douyin.com/video/123',$5,$6::jsonb,'direct','failed','XMinioStorageFull')`,[jid,bid,workspace,material,localProduct,JSON.stringify({id:material,assetId:asset,sharedWorkspaceId:publisher,sharedMaterialId:material,title:'Old failed public video'})]);
   const retried=await call('POST','/api/v1/video-downloads/'+bid+'/jobs/'+jid+'/retry',{});assert.equal(retried.statusCode,200,retried.body);
   assert.equal(await processNextDirectDownload(workspace),false);
   const finished=await getDownloadBatch(workspace,user,bid);assert.equal(finished.ready,true);assert.equal(finished.jobs[0].materialId,localMaterial);assert.equal(finished.jobs[0].preparationMethod,'workspace_existing');
   assert.equal(puts,0);assert.equal(reads,0);
  });
  await t.test('old browser task without an asset snapshot resolves current public media on resume',async()=>{
   const bid=randomUUID(),jid=randomUUID();
   await query(`INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,'{"sourceIds":[],"productIds":[],"purpose":"bulk"}')`,[bid,privateWorkspace,user,randomUUID()]);
   // Use a new exact-identity local product so no prior local reference can satisfy the task.
   const exactProduct=freshProduct;
   await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,product_id,source_metadata,mode,status,updated_at)
    VALUES($1,$2,$3,0,$4,'https://www.douyin.com/video/123',$5,$6::jsonb,'browser','awaiting_rpa',now()-interval '2 days')`,[jid,bid,privateWorkspace,material,exactProduct,JSON.stringify({id:material,title:'Old browser source'})]);
   assert.ok((await getDownloadBatch(privateWorkspace,user,bid)).pausedAt);
   const finished=await resumeDownloadBatch(privateWorkspace,user,bid,{allowPaused:true,retryFailed:true});
   assert.equal(finished.ready,true);assert.equal(finished.jobs[0].preparationMethod,'shared_reference');assert.equal(finished.jobs[0].attempts,0);
   assert.equal(puts,0);assert.equal(reads,0);
   await query("UPDATE products SET external_id='different-product-id' WHERE id=$1",[freshProduct]);
  });
  await t.test('resume queues a missing shared object without reusing stale snapshots or copying bytes',async()=>{
   const bid=randomUUID(),jid=randomUUID();
   await query(`INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,'{"sourceIds":[],"productIds":[],"purpose":"bulk"}')`,[bid,workspace,user,randomUUID()]);
   await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,product_id,source_metadata,mode,status,updated_at)
    VALUES($1,$2,$3,0,$4,'https://www.douyin.com/video/123',$5,$6::jsonb,'browser','awaiting_rpa',now()-interval '2 days')`,[jid,bid,workspace,material,localProduct,JSON.stringify({id:material,assetId:asset,sharedWorkspaceId:publisher,sharedMaterialId:material,title:'Missing shared file'})]);
   try{
    present=false;
    assert.ok((await getDownloadBatch(workspace,user,bid)).pausedAt);
    const resumed=await resumeDownloadBatch(workspace,user,bid,{allowPaused:true,retryFailed:true});
    assert.equal(resumed.ready,false);assert.equal(resumed.pausedAt,null);
    assert.equal(resumed.jobs[0].status,'awaiting_rpa');assert.equal(resumed.jobs[0].materialId,null);assert.equal(resumed.jobs[0].attempts,0);
    const snapshot=(await query('SELECT source_metadata FROM video_download_jobs WHERE id=$1',[jid]))!.rows[0].source_metadata;
    assert.equal(snapshot.assetId,undefined);assert.equal(snapshot.sharedWorkspaceId,undefined);assert.equal(snapshot.sharedMaterialId,undefined);
    assert.equal(puts,0);assert.equal(reads,0);
   }finally{
    present=true;await query("UPDATE video_download_jobs SET status='cancelled' WHERE id=$1",[jid]);
   }
  });
  await t.test('stopping sharing preserves existing references',async()=>{
   process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID='';
   const unlinkedProduct=randomUUID();
   await query("INSERT INTO products(id,workspace_id,external_platform,external_id,title) VALUES($1,$2,'doubao_search','another-unlinked-product-id','Unlinked product')",[unlinkedProduct,privateWorkspace]);
   await assert.rejects(create(randomUUID(),privateWorkspace,unlinkedProduct),/唯一关联/);
   assert.equal((await getDownloadBatch(workspace,user,await create())).jobs[0].materialId,localMaterial);
   assert.equal((await call('GET','/api/v1/video-materials/'+localMaterial+'/media')).statusCode,200);
   process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID=publisher;
  });
  await t.test('deletion does not remove other workspace files and shared paths are immutable',async()=>{
   assert.equal((await call('DELETE','/api/v1/assets/'+asset,undefined,publisherToken)).statusCode,200);
   assert.equal((await call('GET','/api/v1/video-materials/'+otherMaterial+'/media',undefined,otherToken)).statusCode,200);
   assert.equal((await call('DELETE','/api/v1/assets/'+localAsset)).statusCode,200);
   assert.equal((await call('GET','/api/v1/assets/'+localAsset+'/content')).statusCode,404);
   assert.equal((await call('GET','/api/v1/video-materials/'+otherMaterial+'/media',undefined,otherToken)).statusCode,200);
   assert.equal(deletes,0);assert.equal(puts,0);
   await assert.rejects(query('UPDATE assets SET object_key=$2 WHERE id=$1',[otherAsset,'replacement']),/immutable/);
  });
 }finally{
  await app.close();t.mock.restoreAll();await dispose();
  if(previousShared===undefined)delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID=previousShared;
  if(previousRedis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=previousRedis;
 }
});
