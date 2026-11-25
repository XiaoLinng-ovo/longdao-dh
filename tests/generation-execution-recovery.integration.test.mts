import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution, assertGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { generationJobId } from '../apps/server/src/infrastructure/jobs/generation.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import type { VideoConfig } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { originalShot, originalShotIdentity, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import { recoverInterruptedGenerations } from '../apps/server/src/modules/generation-recovery.ts';
import { saveGenerationStage } from '../apps/server/src/workers/generation-progress.ts';
import { persistGenerationOutputs, processGenerationJob } from '../apps/server/src/workers/generation.ts';

test('interrupted video execution recovery is durable, fenced and bounded', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async t => {
  const dispose = await billingTestDatabase();
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID();
  const originalFetch=globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Live provider calls are forbidden'); });
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Execution recovery fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Execution recovery fixture')", [workspace, org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Recovery fixture')", [user, user + '@test.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [user, workspace]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [user]);
    const create = async ({ stale = true, status = 'running', recoveries = 0, snapshot = { version: 1 } as unknown } = {}) => {
      const id = randomUUID(), token = randomUUID();
      await query(
        `INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,created_by,
          started_at,updated_at,execution_token,execution_heartbeat_at,execution_recoveries,input_snapshot,provider_result)
         VALUES($1::uuid,$2,'product-video',$3,$1::text,'{"renderMode":"ai-original","workflowVersion":2}'::jsonb,$4,
           now()-interval '5 minutes',now()-interval '3 minutes',$5,
           now()-($6::int*interval '1 second'),$7,$8::jsonb,'{"metadata":{"originalResume":{"saved":true}}}'::jsonb)`,
        [id, workspace, status, user, token, stale ? 180 : 0, recoveries, snapshot ? JSON.stringify(snapshot) : null]);
      return { id, token };
    };
    const get = async (id: string) => (await query('SELECT * FROM generation_tasks WHERE id=$1', [id]))!.rows[0];
    await t.test('fresh heartbeat is authoritative, even when other timestamps are old', async () => {
      const current = await create({ stale: false });
      assert.deepEqual(await recoverInterruptedGenerations(), { recovered: 0, failed: 0 });
      assert.equal((await get(current.id)).execution_token, current.token);
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [current.id]);
    });
    await t.test('competing sweeps recover once, preserving the provider checkpoint and reservation identity', async () => {
      const task = await create();
      await query(
        `INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint)
         VALUES($1,$2,1,1,'saved-plan','already-paid-upstream-job','saved-config')`, [workspace, task.id]);
      const before = await get(task.id);
      const outcomes = await Promise.all([recoverInterruptedGenerations(), recoverInterruptedGenerations()]);
      assert.equal(outcomes.reduce((sum, r) => sum + r.recovered, 0), 1);
      const after = await get(task.id);
      assert.equal(after.status, 'queued'); assert.equal(after.execution_recoveries, 1);
      assert.equal(after.execution_token, null); assert.equal(after.retry_count, before.retry_count);
      assert.deepEqual(after.provider_result, before.provider_result); assert.deepEqual(after.input_snapshot, before.input_snapshot);
      assert.equal((await query('SELECT provider_job_id FROM fission_original_shots WHERE task_id=$1', [task.id]))!.rows[0].provider_job_id, 'already-paid-upstream-job');
      assert.equal((await query("SELECT count(*)::int n FROM outbox_events WHERE payload->>'taskId'=$1 AND event_type='generation.requested'", [task.id]))!.rows[0].n, 1);
      await assert.rejects(() => withGenerationExecution(task.token, () => assertGenerationExecution(task.id, workspace)), { code: 'GENERATION_EXECUTION_REPLACED' });
      const newToken = randomUUID();
      await query("UPDATE generation_tasks SET status='running',execution_token=$2,execution_heartbeat_at=now(),started_at=now() WHERE id=$1", [task.id, newToken]);
      await assert.rejects(() => withGenerationExecution(task.token, () => saveGenerationStage(task.id, workspace, 'stale worker')), { code: 'GENERATION_EXECUTION_REPLACED' });
      await withGenerationExecution(newToken, () => saveGenerationStage(task.id, workspace, 'new worker'));
      assert.equal((await get(task.id)).provider_result.metadata.progressInfo.stage, 'new worker');
      const duplicate = await processGenerationJob({ data: { taskId: task.id, workspaceId: workspace, jobType: 'product-video' }, log: async () => {}, updateProgress: async () => {} } as never);
      assert.equal(duplicate.action, 'skipped');
      assert.equal((await get(task.id)).execution_token, newToken);
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [task.id]);
    });
    await t.test('cancelled and successful executions are never revived', async () => {
      const stopped = await create({ status: 'cancelled' }), complete = await create({ status: 'succeeded' });
      assert.deepEqual(await recoverInterruptedGenerations(), { recovered: 0, failed: 0 });
      assert.equal((await get(stopped.id)).status, 'cancelled'); assert.equal((await get(complete.id)).status, 'succeeded');
    });
    await t.test('missing historical snapshots and repeated crashes fail closed instead of resubmitting', async () => {
      const old = await create({ snapshot: null }), repeated = await create({ recoveries: 3 });
      assert.deepEqual(await recoverInterruptedGenerations(), { recovered: 0, failed: 2 });
      assert.equal((await get(old.id)).error_code, 'GENERATION_INPUT_SNAPSHOT_REQUIRED');
      assert.equal((await get(repeated.id)).error_code, 'GENERATION_RECOVERY_EXHAUSTED');
      assert.deepEqual(await recoverInterruptedGenerations(), { recovered: 0, failed: 0 });
    });
    await t.test('a published generation version prevents all rerendering and duplicate output writes', async () => {
      const task = await create({ status: 'succeeded' });
      await query("INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,'{}'::jsonb)", [workspace, task.id]);
      await persistGenerationOutputs({ taskId: task.id, workspaceId: workspace, provider: 'fixture', model: 'fixture', promptVersion: null,
        providerResult: {}, costAmountNumber: null, costCurrency: 'CNY', original: {} as never });
      assert.equal((await query('SELECT count(*)::int n FROM generation_versions WHERE task_id=$1', [task.id]))!.rows[0].n, 1);
    });
    await t.test('recovery delivery cannot collide with a stalled original queue job', () => {
      const id = randomUUID();
      assert.equal(generationJobId(id, 0), 'generation-task-' + id + '-attempt-0');
      assert.notEqual(generationJobId(id, 0, 1), generationJobId(id, 0));
      assert.notEqual(generationJobId(id, 0, 2), generationJobId(id, 0, 1));
    });
    await t.test('recovered provider jobs only GET their saved job and cache; stale executors cannot publish',async child=>{
      const clip=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=64x64:r=10:d=4',
        '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
        {windowsHide:true,timeout:30000,maxBuffer:1024*1024});
      const requests:string[]=[],objects=new Map<string,Buffer>();
      const server=createServer((req,res)=>{
        requests.push(req.method+' '+req.url);req.resume();
        if(req.method!=='GET'){res.writeHead(405);res.end();return;}
        if(req.url==='/v1/videos/paid-job/content'){res.setHeader('content-type','video/mp4');res.end(clip);return;}
        if(req.url==='/v1/videos/paid-job'){res.setHeader('content-type','application/json');res.end(JSON.stringify({id:'paid-job',status:'completed',seconds:4}));return;}
        res.writeHead(404);res.end();
      });
      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
      child.mock.method(globalThis,'fetch',async(input,init)=>{
        assert.equal(new URL(String(input)).hostname,'127.0.0.1','no live provider is permitted');
        assert.equal(init?.method,'GET','recovery must never POST a new video or quote');
        return originalFetch(input,init);
      });
      const config:VideoConfig={configId:randomUUID(),model:'seedance-2.0-mini',apiKey:'fixture',size:'720x1280',durationSeconds:4,
        baseUrl:'http://127.0.0.1:'+(server.address() as {port:number}).port};
      const brief={name:'Shirt',facts:['Cotton'],appearance:'White shirt',prohibitedClaims:'',imageAssetIds:[]};
      const shot={index:1,durationSeconds:4,visual:'White shirt',videoPrompt:'White shirt closeup',voiceover:'Cotton shirt',sellingPoint:'Cotton',factIds:[1]};
      const storage=getObjectStorage();let replaceDuringUpload=false;
      child.mock.method(storage,'readObject',async(_bucket:string,key:string)=>objects.get(key)!);
      child.mock.method(storage,'putObject',async input=>{
        objects.set(input.objectKey,Buffer.from(input.body));
        if(replaceDuringUpload)await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[changing.id,randomUUID()]);
        return {bucket:'fixture',objectKey:input.objectKey,byteSize:input.body.length};
      });
      const seed=async(id:string)=>query(
        'INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint) VALUES($1,$2,1,1,$3,$4,$5)',
        [workspace,id,originalShotIdentity({shot,brief,config}).hash,'paid-job',videoExecutionFingerprint(config)]);
      const run=(id:string,token:string)=>withGenerationExecution(token,()=>originalShot({workspaceId:workspace,taskId:id,variantIndex:1,
        shot,brief,reference:Buffer.from('unused on resume'),config,onProgress:()=>assertGenerationExecution(id,workspace)}));
      let changing:{id:string;token:string};
      try{
        const recovered=await create();await seed(recovered.id);
        assert.deepEqual(await recoverInterruptedGenerations(),{recovered:1,failed:0});
        const token=randomUUID();await query("UPDATE generation_tasks SET status='running',execution_token=$2,execution_heartbeat_at=now(),started_at=now() WHERE id=$1",[recovered.id,token]);
        const result=await run(recovered.id,token);
        assert.equal(result.providerJobId,'paid-job');assert.deepEqual(result.bytes,clip);assert.ok(result.generatedAssetId);
        assert.deepEqual(requests,['GET /v1/videos/paid-job','GET /v1/videos/paid-job/content']);
        const cached=await run(recovered.id,token);assert.equal(cached.generatedAssetId,result.generatedAssetId);assert.equal(requests.length,2);
        await assert.rejects(()=>run(recovered.id,recovered.token),{code:'GENERATION_EXECUTION_REPLACED'});
        await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[recovered.id]);
        changing=await create({stale:false});await seed(changing.id);replaceDuringUpload=true;
        await assert.rejects(()=>run(changing.id,changing.token),{code:'GENERATION_EXECUTION_REPLACED'});
        const checkpoint=(await query('SELECT provider_job_id,asset_id FROM fission_original_shots WHERE task_id=$1',[changing.id]))!.rows[0];
        assert.equal(checkpoint.provider_job_id,'paid-job');assert.equal(checkpoint.asset_id,null);
        assert.ok([...objects.keys()].some(key=>key.endsWith('-'+changing.token+'.mp4')),'uploads use an execution-specific path');
        assert.ok(requests.every(request=>request.startsWith('GET ')));
      }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
    });
  } finally { await dispose(); }
});
