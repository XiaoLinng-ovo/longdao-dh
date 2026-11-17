import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { createDownloadBatch, getDownloadBatch, prepareManualUpload } from '../apps/server/src/modules/video-download-service.ts';

test('download lifecycle uses isolated fixtures without storage writes or workers', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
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
  } finally {
    if (originalProbe===undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH=originalProbe;
    await app.close(); await dispose();
  }
});
