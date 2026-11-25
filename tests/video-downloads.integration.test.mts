import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, closeDatabase, withTransaction, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';
import { claimDownloadJob, failDownloadJob, ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.ts';
import { processNextDirectDownload } from '../apps/server/src/workers/video-downloads.ts';

test('isolated persistent download → real storage → verified material: retry, fencing, scope, idempotency and restore', {timeout:120000}, async t=>{
 const pool=getPool(),storage=getObjectStorage();if(!pool||!storage.isConfigured())return t.skip('Database/storage required');
 const workspaceId=randomUUID(),otherWorkspaceId=randomUUID(),organizationId=randomUUID(),userId=randomUUID(),otherUserId=randomUUID(),productId=randomUUID();
 const app=buildApp();const keys=new Set<string>();
 try{
  const imported=JSON.parse(await readFile(new URL('../packages/contracts/data/buyin-hot-videos.json',import.meta.url),'utf8'))[0];
  const externalId=imported.productId.replace('buyin-product-','');
  await withTransaction(async c=>{
   await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[organizationId,'Download isolated verification']);
   await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3),($4,$2,$3)',[workspaceId,organizationId,'Download verification',otherWorkspaceId]);
   await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3),($4,$5,$3)',[userId,userId+'@verification.invalid','Download verifier',otherUserId,otherUserId+'@verification.invalid']);
   await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin'),($3,$2,'platform_admin'),($3,$4,'platform_admin')",[userId,workspaceId,otherUserId,otherWorkspaceId]);
   await c.query("INSERT INTO products(id,workspace_id,title,external_platform,external_id,metadata) VALUES($1,$2,$3,'douyin',$4,$5::jsonb)",[productId,workspaceId,imported.productName,externalId,JSON.stringify({rawCollection:{productId:externalId}})]);
  });
  const session=await createSession(userId,workspaceId),otherSession=await createSession(otherUserId,workspaceId),tenantSession=await createSession(otherUserId,otherWorkspaceId);
  const headers={authorization:'Bearer '+session.token};
  const call=async(method:'GET'|'POST',url:string,payload?:unknown,expected=200,auth=headers)=>{
   const res=await app.inject({method,url,headers:auth,...(payload===undefined?{}:{payload})});assert.equal(res.statusCode,expected,method+' '+url+' '+res.body);return res.json().data;
  };
  const media=await renderProductVideo({scenes:[{headline:'Isolated ingestion',subline:'Synthetic file',bullets:['No paid calls'],publishCopy:'Fixture'}],options:{seconds:3,fps:12,width:360,height:640}});
  await storage.ensureBucket();
  const makeSource=async(title:string)=>{
   const id=randomUUID(),assetId=randomUUID();
   await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,$3,$4,'video','video/mp4',0,'pending')",[assetId,workspaceId,storage.defaultBucket,workspaceId+'/source-placeholder/'+id]);
   await query('INSERT INTO video_materials(id,workspace_id,asset_id,product_id,title,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[id,workspaceId,assetId,productId,title,JSON.stringify({sourceUrl:'https://www.douyin.com/video/1234567890123456789'})]);return id;
  };
  const sourceId=await makeSource('Download source A'),sourceB=await makeSource('Download source B');
  assert.equal(await call('POST','/api/v1/video-materials/preview',{sourceId}),null);
  await call('POST','/api/v1/video-materials/preview',{sourceId},401,{});
  const requestKey=randomUUID();
  const input={requestKey,sourceIds:[sourceId,sourceB],productIds:[productId],purpose:'bulk' as const};
  const batch=await call('POST','/api/v1/video-downloads',input,201);
  assert.equal(batch.purpose,'bulk');assert.equal(batch.jobs.length,2);assert.equal(batch.ready,false);assert.equal(batch.jobs[0].status,'awaiting_rpa');assert.equal(batch.jobs[0].mode,'browser');assert.equal(batch.jobs[0].leaseToken,undefined);
  await query("INSERT INTO video_download_agents(workspace_id,state,detail,heartbeat_at) VALUES($1,'ready','专用浏览器在线',now()) ON CONFLICT(workspace_id) DO UPDATE SET state='ready',detail='专用浏览器在线',heartbeat_at=now()",[workspaceId]);
  assert.equal((await call('POST','/api/v1/video-downloads/'+batch.id+'/browser-login',{})).id,batch.id,'An online agent is reused instead of launching another browser');
  assert.equal((await call('POST','/api/v1/video-downloads',input,201)).id,batch.id);
  await call('POST','/api/v1/video-downloads',{...input,sourceIds:[sourceId]},409);
  const activeBatch=await call('GET','/api/v1/video-downloads/active');assert.equal(activeBatch.id,batch.id);assert.equal(activeBatch.purpose,'bulk');
  await call('GET','/api/v1/video-downloads/'+batch.id,undefined,404,{authorization:'Bearer '+otherSession.token});
  await call('GET','/api/v1/video-downloads/'+batch.id,undefined,404,{authorization:'Bearer '+tenantSession.token});
  await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[sourceId],productIds:[]},409,{authorization:'Bearer '+tenantSession.token});
  const prefix=(job:any)=>'/api/v1/video-downloads/'+batch.id+'/jobs/'+job.id;
  const put=async(signed:any,bytes:Buffer)=>{keys.add(signed.objectKey);const res=await fetch(signed.url,{method:'PUT',headers:{'Content-Type':'video/mp4'},body:new Uint8Array(bytes)});assert.equal(res.status,200);};
  const first=batch.jobs[0],second=batch.jobs[1];
  const bad=await call('POST',prefix(first)+'/upload-url',{});await put(bad,Buffer.from('<html>not video</html>'));
  await call('POST',prefix(first)+'/complete',{token:bad.token},422);
  assert.equal((await call('GET','/api/v1/video-downloads/'+batch.id)).jobs[0].status,'failed');
  await call('POST',prefix(first)+'/retry',{});
  const signed=await call('POST',prefix(first)+'/upload-url',{});await put(signed,media.buffer);
  let progress=await call('POST',prefix(first)+'/complete',{token:signed.token});
  assert.equal(progress.ready,false);assert.equal(progress.jobs[0].status,'succeeded');
  const materialId=progress.jobs[0].materialId;
  assert.equal((await call('POST',prefix(first)+'/complete',{token:signed.token})).jobs[0].materialId,materialId);
  await call('POST','/api/v1/video-downloads/'+batch.id+'/acknowledge',{},409);
  const saved=(await query<any>('SELECT v.*,a.object_key,a.checksum,a.byte_size,a.width,a.height FROM video_materials v JOIN assets a ON a.id=v.asset_id WHERE v.id=$1',[materialId]))!.rows[0];
  keys.add(saved.object_key);assert.equal(saved.product_id,productId);assert.equal(saved.review_status,'approved');assert.equal(saved.metadata.originalSourceId,sourceId);assert.equal(saved.metadata.mediaValidated,true);assert.equal(saved.metadata.productArchive.productId,productId);assert.equal(saved.metadata.productArchive.productName,imported.productName);assert.ok(saved.object_key.startsWith(`${workspaceId}/products/${productId}/videos/`));assert.equal(saved.width,360);assert.equal(saved.height,640);
  const bytes=await storage.readObject(storage.defaultBucket,saved.object_key,250*1024*1024);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),saved.checksum);assert.equal(Number(saved.byte_size),bytes.length);
  const sourcePreview=await call('POST','/api/v1/video-materials/preview',{sourceId});
  assert.equal(sourcePreview.materialId,materialId);assert.ok(sourcePreview.previewUrl);assert.ok(Date.parse(sourcePreview.expiresAt)>Date.now());
  assert.equal((await call('POST','/api/v1/video-materials/preview',{sourceId:materialId})).materialId,materialId);
  assert.equal(await call('POST','/api/v1/video-materials/preview',{sourceId},200,{authorization:'Bearer '+tenantSession.token}),null);
  const playback=await app.inject({method:'GET',url:sourcePreview.previewUrl,headers:{...headers,range:'bytes=0-63'}});
  assert.equal(playback.statusCode,206);assert.deepEqual(playback.rawPayload,bytes.subarray(0,64));
  assert.equal(sourcePreview.coverUrl,'/api/v1/video-materials/'+materialId+'/cover');
  const cover=await app.inject({method:'GET',url:sourcePreview.coverUrl,headers});
  assert.equal(cover.statusCode,200);assert.equal(cover.headers['cache-control'],'private, no-store');
  assert.ok(cover.headers['content-type']?.startsWith('image/'));assert.ok(cover.rawPayload.byteLength>0);
  assert.equal(cover.headers.location,undefined);
  assert.equal((await app.inject({method:'GET',url:sourcePreview.coverUrl})).statusCode,401);
  assert.equal((await app.inject({method:'GET',url:sourcePreview.coverUrl,headers:{authorization:'Bearer '+tenantSession.token}})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:sourcePreview.coverUrl,headers})).statusCode,200);
  const signedB=await call('POST',prefix(second)+'/upload-url',{});await put(signedB,media.buffer);
  progress=await call('POST',prefix(second)+'/complete',{token:signedB.token});assert.equal(progress.ready,true);
  const completedBatch=await call('GET','/api/v1/video-downloads/active');assert.equal(completedBatch.id,batch.id,'Completed batches survive refresh until acknowledged');assert.equal(completedBatch.purpose,'bulk');
  await call('POST','/api/v1/video-downloads/'+batch.id+'/acknowledge',{});assert.equal(await call('GET','/api/v1/video-downloads/active'),null);
  // Reopening a preview restores its existing task, and repeated clicks reuse
  // the active batch instead of starting another browser download.
  const previewDownload=await call('POST','/api/v1/video-materials/preview-download',{sourceId:imported.id,productIds:[productId],requestKey:randomUUID()},201);
  const repeatedPreview=await call('POST','/api/v1/video-materials/preview-download',{sourceId:imported.id,productIds:[productId],requestKey:randomUUID()});
  assert.equal(repeatedPreview.id,previewDownload.id);
  assert.equal((await call('POST','/api/v1/video-materials/preview-download-progress',{sourceId:imported.id})).id,previewDownload.id);
  await call('POST','/api/v1/video-downloads/'+previewDownload.id+'/cancel',{});
  assert.equal(await call('POST','/api/v1/video-materials/preview-download-progress',{sourceId:imported.id}),null);
  // Preview-only uploads neither race automatic downloads nor restore into the fission flow.
  const previewInput={sourceId:imported.id,productIds:[productId],requestKey:randomUUID()};
  const previewBatch=await call('POST','/api/v1/video-materials/preview-upload',previewInput,201);
  assert.equal((await call('POST','/api/v1/video-materials/preview-upload',previewInput,201)).id,previewBatch.id);
  await call('POST','/api/v1/video-downloads',{sourceIds:[imported.id],productIds:[productId],requestKey:previewInput.requestKey},409);
  assert.equal(await call('GET','/api/v1/video-downloads/active'),null);
  assert.equal(await claimDownloadJob('browser',workspaceId),undefined);
  const previewPrefix='/api/v1/video-downloads/'+previewBatch.id+'/jobs/'+previewBatch.jobs[0].id;
  const previewUpload=await call('POST',previewPrefix+'/upload-url',{});await put(previewUpload,media.buffer);
  const previewResult=await call('POST',previewPrefix+'/complete',{token:previewUpload.token});
  assert.equal(previewResult.ready,true);assert.equal(await call('GET','/api/v1/video-downloads/active'),null);
  const previewSource=await call('POST','/api/v1/video-materials/preview',{sourceId:imported.id});
  assert.equal(previewSource.materialId,previewResult.jobs[0].materialId);
  const previewAsset=(await query<any>('SELECT a.id,a.object_key FROM assets a JOIN video_materials v ON v.asset_id=a.id WHERE v.id=$1',[previewSource.materialId]))!.rows[0];
  keys.add(previewAsset.object_key);
  await query("UPDATE assets SET status='pending' WHERE id=$1",[previewAsset.id]);
  assert.equal(await call('POST','/api/v1/video-materials/preview',{sourceId:imported.id}),null);
  await query("UPDATE assets SET status='ready',deleted_at=now() WHERE id=$1",[previewAsset.id]);
  assert.equal(await call('POST','/api/v1/video-materials/preview',{sourceId:imported.id}),null);
  await query('UPDATE assets SET deleted_at=NULL WHERE id=$1',[previewAsset.id]);
  await storage.deleteObject(storage.defaultBucket,previewAsset.object_key);
  await call('POST','/api/v1/video-materials/preview',{sourceId:imported.id},409);
  // Static imported IDs resolve to an actual canonical product, not a fabricated UUID.
  const catalogue=JSON.parse(await readFile(new URL('../packages/contracts/data/buyin-hot-videos.json',import.meta.url),'utf8'));
  const mismatched=catalogue.find((source:{productId:string})=>source.productId!==imported.productId);
  const rejected=await app.inject({method:'POST',url:'/api/v1/video-downloads',headers,payload:{requestKey:randomUUID(),sourceIds:[mismatched.id],productIds:[productId]}});
  assert.equal(rejected.statusCode,409);
  assert.equal(rejected.json().error.code,'DOWNLOAD_SOURCE_UNASSOCIATED');
  assert.ok(rejected.json().error.message.includes(mismatched.productId.replace('buyin-product-','')));
  const mapped=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[imported.id],productIds:[productId]},201);assert.equal(mapped.jobs[0].productId,productId);
  const leased=await claimDownloadJob('browser',workspaceId);assert.ok(leased);
  await call('POST','/api/v1/video-downloads/'+mapped.id+'/cancel',{});
  await assert.rejects(()=>ingestDownloadBuffer(leased!,media.buffer),/任务已结束|DOWNLOAD_LEASE_INVALID/);
  assert.equal(await call('GET','/api/v1/video-downloads/active'),null);
  const expired=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[sourceId],productIds:[productId]},201);
  const expiredLease=await claimDownloadJob('browser',workspaceId);assert.ok(expiredLease);
  await query("UPDATE video_download_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[expiredLease!.id]);await claimDownloadJob('browser',workspaceId);
  assert.equal((await call('GET','/api/v1/video-downloads/'+expired.id)).jobs[0].status,'failed');
  await assert.rejects(()=>ingestDownloadBuffer(expiredLease!,media.buffer));
  await call('POST','/api/v1/video-downloads/'+expired.id+'/cancel',{});
  // Reusing a stored original still validates real bytes, with no external webpage or AI call.
  const direct=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[materialId],productIds:[productId]},201);assert.equal(direct.jobs[0].mode,'direct');
  await processNextDirectDownload(workspaceId);
  let result=await call('GET','/api/v1/video-downloads/'+direct.id);
  for(let i=0;i<20&&!result.ready;i++){await new Promise(r=>setTimeout(r,250));result=await call('GET','/api/v1/video-downloads/'+direct.id);}
  assert.equal(result.ready,true);assert.equal(result.jobs[0].productId,productId);
  // Browser-only sources are recoverable through a supplied URL without losing
  // the immutable source/product identity.
  const missingSource=await makeSource('Still missing browser source');
  const automatic=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[missingSource],productIds:[productId]},201);
  const browserLease=await claimDownloadJob('browser',workspaceId);assert.ok(browserLease);
  await failDownloadJob(browserLease!.id,browserLease!.leaseToken!,'视频需要登录，请上传原视频');
  const automaticPrefix='/api/v1/video-downloads/'+automatic.id+'/jobs/'+automatic.jobs[0].id;
  assert.equal((await call('GET','/api/v1/video-downloads/'+automatic.id)).jobs[0].status,'failed');
  // Login confirmation restores only the existing browser task. It never creates
  // a replacement batch or alters the selected source/product relationship.
  const resumed=await call('POST','/api/v1/video-downloads/'+automatic.id+'/browser-login/continue',{});
  assert.equal(resumed.id,automatic.id);assert.equal(resumed.jobs[0].status,'awaiting_rpa');assert.equal(resumed.jobs[0].error,null);
  const resumedLease=await claimDownloadJob('browser',workspaceId);assert.ok(resumedLease);
  await failDownloadJob(resumedLease!.id,resumedLease!.leaseToken!,'视频需要登录，请上传原视频');
  await call('POST',automaticPrefix+'/download-url',{url:'http://127.0.0.1/secret.mp4'},422);
  await call('POST',automaticPrefix+'/download-url',{url:'file:///private'},422);
  await call('POST',automaticPrefix+'/download-url',{url:'https://8.8.8.8/original.mp4'},404,{authorization:'Bearer '+otherSession.token});
  const supplied=await call('POST',automaticPrefix+'/download-url',{url:'https://8.8.8.8/original.mp4'});
  assert.equal(supplied.jobs[0].status,'queued');assert.equal(supplied.jobs[0].mode,'direct');
  assert.equal(supplied.jobs[0].sourceUrl,automatic.jobs[0].sourceUrl);
  await processNextDirectDownload(workspaceId,{direct:async url=>{assert.equal(url,'https://8.8.8.8/original.mp4');return media.buffer;},resolve:async()=>{throw new Error('Unexpected page request');}});
  const recovered=await call('GET','/api/v1/video-downloads/'+automatic.id);
  assert.equal(recovered.ready,true);assert.equal(recovered.jobs[0].productId,productId);
  const recoveredMaterial=(await query<any>('SELECT metadata FROM video_materials WHERE id=$1',[recovered.jobs[0].materialId]))!.rows[0];
  assert.equal(recoveredMaterial.metadata.originalSourceUrl,automatic.jobs[0].sourceUrl);
  await call('POST',automaticPrefix+'/download-url',{url:'https://8.8.8.8/another.mp4'},409);
  await call('POST','/api/v1/video-downloads/'+automatic.id+'/acknowledge',{});
  const parsed=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[await makeSource('Parser source')],productIds:[productId]},201);
  const parsedLease=await claimDownloadJob('browser',workspaceId);assert.ok(parsedLease);
  await ingestDownloadBuffer(parsedLease!,media.buffer);
  assert.equal((await call('GET','/api/v1/video-downloads/'+parsed.id)).ready,true);
  await call('POST','/api/v1/video-downloads/'+parsed.id+'/acknowledge',{});
  // Parallel/manual stale upload completion is fenced after cancellation.
  const cancel=await call('POST','/api/v1/video-downloads',{requestKey:randomUUID(),sourceIds:[await makeSource('Cancelled source')],productIds:[productId]},201);
  const p='/api/v1/video-downloads/'+cancel.id+'/jobs/'+cancel.jobs[0].id;
  const stale=await call('POST',p+'/upload-url',{});await put(stale,media.buffer);
  await call('POST','/api/v1/video-downloads/'+cancel.id+'/cancel',{});await call('POST',p+'/complete',{token:stale.token},409);
 }finally{
  const objects=await query<{object_key:string}>('SELECT object_key FROM assets WHERE workspace_id=$1',[workspaceId]);for(const row of objects?.rows??[])keys.add(row.object_key);
  for(const key of keys)await storage.deleteObject(storage.defaultBucket,key);
  await app.close();
  await withTransaction(async c=>{
   for(const table of ['video_download_agents','video_download_jobs','video_download_batches','audit_logs','video_materials','assets','products','sessions','memberships'])await c.query('DELETE FROM '+table+' WHERE workspace_id=ANY($1::uuid[])',[[workspaceId,otherWorkspaceId]]);
   await c.query('DELETE FROM workspaces WHERE id=ANY($1::uuid[])',[[workspaceId,otherWorkspaceId]]);await c.query('DELETE FROM organizations WHERE id=$1',[organizationId]);await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[userId,otherUserId]]);
  });await closeDatabase();
 }
});
