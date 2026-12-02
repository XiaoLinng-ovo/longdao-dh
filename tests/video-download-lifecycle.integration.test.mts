import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { createDownloadBatch, getDownloadBatch, prepareManualUpload } from '../apps/server/src/modules/video-download-service.ts';
import { claimDownloadJob, resumeDownloadBatch } from '../apps/server/src/modules/video-download-service.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';

test('download lifecycle uses isolated fixtures without storage writes or workers', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  t.mock.method(S3CompatibleStorage.prototype,'isConfigured',()=>true);
  t.mock.method(S3CompatibleStorage.prototype,'checkObject',async()=>true);
  const app = buildApp(); app.log.level = 'silent';
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspace = randomUUID();
  const userId = randomUUID(), otherUser = randomUUID(), productId = randomUUID();
  const readyId = randomUUID(), pendingId = randomUUID(), assetId = randomUUID();
  const originalProbe = process.env.FFPROBE_PATH;
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId,'Download lifecycle fixtures']);
    for (const id of [workspaceId,otherWorkspace]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id,organizationId,'Isolated fixture']);
    for (const id of [userId,otherUser]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id,id+'@test.invalid','Lifecycle fixture']);
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
      for (const space of [workspaceId,otherWorkspace]) await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [id,space]);
    }
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [productId,workspaceId,'Lifecycle product']);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture-only',$3,'video','video/mp4',100,'ready')", [assetId,workspaceId,assetId]);
    for (const id of [readyId,pendingId]) await query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,metadata,review_status) VALUES($1,$2,$3,$4,$5,$6::jsonb,'pending')",
      [id,workspaceId,productId,id===readyId?assetId:null,'Lifecycle source',JSON.stringify({downloadStatus:'link_only',sourceUrl:'https://example.com/fixture.mp4'})]);
    const headers = {authorization:'Bearer '+(await createSession(userId,workspaceId)).token};
    const otherHeaders = {authorization:'Bearer '+(await createSession(otherUser,workspaceId)).token};
    const otherSpaceHeaders = {authorization:'Bearer '+(await createSession(userId,otherWorkspace)).token};
    let mixedId: string;
    const terminate = async (id:string) => query("UPDATE video_download_jobs SET status='failed' WHERE batch_id=$1 AND status<>'succeeded'", [id]);

    await t.test('already ingested selection reuses material without requiring FFprobe', async () => {
      process.env.FFPROBE_PATH = 'D:/missing-lifecycle-fixture/ffprobe.exe';
      const id = await createDownloadBatch(workspaceId,userId,randomUUID(),[readyId],[productId],'test');
      const batch = await getDownloadBatch(workspaceId,userId,id);
      assert.equal(batch.ready,true); assert.equal(batch.jobs[0].materialId,readyId);
      if (originalProbe===undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH=originalProbe;
    });
    await t.test('mixed selection queues only missing files and returns normalized original context', async () => {
      const key=randomUUID();
      mixedId=await createDownloadBatch(workspaceId,userId,key,[readyId,pendingId],[productId],'test');
      const batch=await getDownloadBatch(workspaceId,userId,mixedId);
      assert.equal(batch.ready,false);
      assert.equal(batch.jobs.find(j=>j.sourceId===readyId)?.materialId,readyId);
      assert.equal(batch.jobs.find(j=>j.sourceId===readyId)?.status,'succeeded');
      assert.equal(batch.jobs.find(j=>j.sourceId===pendingId)?.status,'queued');
      assert.deepEqual(batch.selection.sourceIds,[readyId,pendingId].sort());
      assert.equal(await createDownloadBatch(workspaceId,userId,key,[pendingId,readyId],[productId],'test'),mixedId);
      await assert.rejects(createDownloadBatch(workspaceId,userId,key,[pendingId],[productId],'test'),{code:'DOWNLOAD_REQUEST_CONFLICT'});
      await terminate(mixedId);
    });
    let currentId:string;
    await t.test('failed historical batch allows a new batch; concurrent creates admit one active batch', async () => {
      const outcomes=await Promise.allSettled([1,2].map(()=>createDownloadBatch(workspaceId,userId,randomUUID(),[pendingId],[productId],'test')));
      const success=outcomes.filter(result=>result.status==='fulfilled');
      assert.equal(success.length,1);
      const failure=outcomes.find(result=>result.status==='rejected');
      assert.equal(failure?.status==='rejected'&&failure.reason.code,'DOWNLOAD_BATCH_ACTIVE');
      currentId=(success[0] as PromiseFulfilledResult<string>).value;
      assert.equal((await getDownloadBatch(workspaceId,userId,mixedId)).jobs.find(j=>j.sourceId===pendingId)?.status,'failed');
    });
    await t.test('historical retry and upload cannot compete with another active batch', async () => {
      const old=await getDownloadBatch(workspaceId,userId,mixedId);
      const job=old.jobs.find(j=>j.sourceId===pendingId)!;
      const response=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+mixedId+'/jobs/'+job.id+'/retry',headers});
      assert.equal(response.statusCode,409,response.body);assert.equal(response.json().error.code,'DOWNLOAD_BATCH_ACTIVE');
      await assert.rejects(prepareManualUpload(workspaceId,userId,mixedId,job.id),{code:'DOWNLOAD_BATCH_ACTIVE'});
      assert.equal((await getDownloadBatch(workspaceId,userId,mixedId)).jobs.find(j=>j.id===job.id)?.status,'failed');
    });
    await t.test('active batch is preferred over newer failed history; history is owner and workspace scoped', async () => {
      await query("UPDATE video_download_batches SET created_at=now()+interval '1 hour' WHERE id=$1",[mixedId]);
      const active=await app.inject({method:'GET',url:'/api/v1/video-downloads/active',headers});
      assert.equal(active.json().data.id,currentId,active.body);
      const history=await app.inject({method:'GET',url:'/api/v1/video-downloads/history',headers});
      assert.equal(history.statusCode,200,history.body);
      assert.ok(history.json().data.some((b:{id:string})=>b.id===mixedId));
      for (const isolatedHeaders of [otherHeaders,otherSpaceHeaders]) {
        const isolated=await app.inject({method:'GET',url:'/api/v1/video-downloads/history',headers:isolatedHeaders});
        assert.deepEqual(isolated.json().data,[]);
        const forbidden=await app.inject({method:'GET',url:'/api/v1/video-downloads/'+mixedId,headers:isolatedHeaders});
        assert.equal(forbidden.statusCode,404,forbidden.body);
      }
    });
    await t.test('after active completion a historical failed job can be retried without losing successful entries', async () => {
      await terminate(currentId);
      const old=await getDownloadBatch(workspaceId,userId,mixedId);
      const job=old.jobs.find(j=>j.sourceId===pendingId)!;
      const retried=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+mixedId+'/jobs/'+job.id+'/retry',headers});
      assert.equal(retried.statusCode,200,retried.body);
      assert.equal(retried.json().data.jobs.find((j:{id:string})=>j.id===job.id).status,'queued');
      assert.equal(retried.json().data.jobs.find((j:{sourceId:string})=>j.sourceId===readyId).materialId,readyId);
    });
    await terminate(mixedId);
    await t.test('stalled batches persist pause, cannot be leased, and do not block new tasks', async () => {
      const old=await createDownloadBatch(workspaceId,userId,randomUUID(),[pendingId],[productId],'test','bulk');
      await query("UPDATE video_download_jobs SET updated_at=now()-interval '2 days' WHERE batch_id=$1",[old]);
      const restored=await app.inject({method:'GET',url:'/api/v1/video-downloads/active',headers});
      assert.ok((await getDownloadBatch(workspaceId,userId,old)).pausedAt);
      assert.equal(restored.statusCode,200,restored.body);
      assert.equal(await claimDownloadJob('direct',workspaceId),undefined);
      const history=await app.inject({method:'GET',url:'/api/v1/video-downloads/history',headers});
      const paused=history.json().data.find((b:{id:string})=>b.id===old);
      assert.ok(paused.pausedAt);assert.equal(paused.active,0);
      const fresh=await createDownloadBatch(workspaceId,userId,randomUUID(),[pendingId],[productId],'test');
      const active=await app.inject({method:'GET',url:'/api/v1/video-downloads/active',headers});
      assert.equal(active.json().data.id,fresh,active.body);
      for(const suffix of ['/resume','/browser-agent/start','/browser-login']){
        const response=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+old+suffix,headers,payload:{}});
        assert.equal(response.statusCode,409,response.body);assert.equal(response.json().error.code,'DOWNLOAD_BATCH_ACTIVE');
      }
      assert.ok((await getDownloadBatch(workspaceId,userId,old)).pausedAt);
      await terminate(fresh);
      for(const suffix of ['/browser-agent/start','/browser-login','/browser-login/continue']){
        const response=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+old+suffix,headers,payload:{}});
        assert.equal(response.statusCode,409,response.body);assert.equal(response.json().error.code,'DOWNLOAD_BATCH_PAUSED');
      }
      await resumeDownloadBatch(workspaceId,userId,old,{allowPaused:true,retryFailed:true});
      const resumed=await getDownloadBatch(workspaceId,userId,old);
      assert.equal(resumed.pausedAt,null);assert.equal(resumed.jobs[0].status,'queued');assert.equal(resumed.jobs[0].attempts,0);
      await terminate(old);
    });
    await t.test('valid leases are protected; expired stalled leases pause without claiming', async () => {
      const id=await createDownloadBatch(workspaceId,userId,randomUUID(),[pendingId],[productId],'test');
      await query("UPDATE video_download_jobs SET status='downloading',lease_token=$2,lease_until=now()+interval '10 minutes',updated_at=now()-interval '2 days' WHERE batch_id=$1",[id,randomUUID()]);
      assert.equal((await getDownloadBatch(workspaceId,userId,id)).pausedAt,null);
      await query("UPDATE video_download_jobs SET lease_until=now()-interval '1 minute' WHERE batch_id=$1",[id]);
      assert.equal(await claimDownloadJob('direct',workspaceId),undefined);
      assert.ok((await getDownloadBatch(workspaceId,userId,id)).pausedAt);
      await terminate(id);
    });
    await t.test('old browser snapshot reuses newly ingested local file before resuming, preserving attempts', async () => {
      const id=randomUUID(),jid=randomUUID();
      await query(`INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[id,workspaceId,userId,randomUUID(),JSON.stringify({sourceIds:[readyId],productIds:[productId],purpose:'bulk'})]);
      await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,product_id,source_metadata,mode,status,updated_at)
        VALUES($1,$2,$3,0,$4,'https://www.douyin.com/video/123',$5,$6::jsonb,'browser','awaiting_rpa',now()-interval '2 days')`,[jid,id,workspaceId,readyId,productId,JSON.stringify({id:readyId,title:'Old no-asset snapshot'})]);
      assert.ok((await getDownloadBatch(workspaceId,userId,id)).pausedAt);
      const forbidden=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+id+'/resume',headers:otherHeaders,payload:{}});
      assert.equal(forbidden.statusCode,404,forbidden.body);
      const response=await app.inject({method:'POST',url:'/api/v1/video-downloads/'+id+'/resume',headers,payload:{}});
      assert.equal(response.statusCode,200,response.body);
      const result=response.json().data;
      assert.equal(result.ready,true);assert.equal(result.pausedAt,null);assert.equal(result.jobs[0].materialId,readyId);
      assert.equal(result.jobs[0].preparationMethod,'workspace_existing');assert.equal(result.jobs[0].attempts,0);
      assert.equal(await claimDownloadJob('browser',workspaceId),undefined);
    });
    await t.test('missing historical object is not reused and obsolete asset snapshots are cleared', async () => {
      const id=await createDownloadBatch(workspaceId,userId,randomUUID(),[readyId],[productId],'test');
      const check=t.mock.method(S3CompatibleStorage.prototype,'checkObject',async()=>false);
      try{
        const result=await resumeDownloadBatch(workspaceId,userId,id,{allowPaused:true,retryFailed:true});
        assert.equal(result.ready,false);assert.equal(result.jobs[0].materialId,null);
        assert.equal(result.jobs[0].status,'queued');
        const job=(await query('SELECT source_metadata FROM video_download_jobs WHERE batch_id=$1',[id]))!.rows[0];
        assert.equal(job.source_metadata.assetId,undefined);assert.equal(job.source_metadata.storageReuse,undefined);
      }finally{check.mock.restore();await terminate(id);}
    });
  } finally {
    if (originalProbe===undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH=originalProbe;
    await app.close(); await dispose();
  }
});
