import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { factAuditVersion } from '../apps/server/src/infrastructure/fission-facts.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { loadFissionReference } from '../apps/server/src/modules/fission-reference.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('recreation billing and video permission gates are atomic across quotes, revocation and retries', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async t => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const [org, workspace, user, asset, picture, video] = Array.from({ length: 6 }, () => randomUUID());
  let token = '', batch: any;
  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, status = 200, code?: string) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, status, response.body);
    const result = response.json();
    if (code) assert.equal(result.error?.code, code, response.body);
    return result.data;
  };
  const snapshot = async () => {
    const counts: Record<string, unknown> = {};
    for (const table of ['generation_tasks','subscription_task_confirmations','billing_quotes','billing_reservations','billing_ledger','fission_batch_operations','fission_original_shots','generation_task_events','outbox_events']) {
      counts[table] = (await query('SELECT count(*)::int AS n FROM ' + table))!.rows[0].n;
    }
    counts.tasks = (await query('SELECT id,status,retry_count FROM generation_tasks ORDER BY id'))!.rows;
    counts.reservations = (await query('SELECT id,status FROM billing_reservations ORDER BY id'))!.rows;
    counts.operations = (await query('SELECT id,committed FROM fission_batch_operations ORDER BY id'))!.rows;
    counts.balance = (await query('SELECT id,available,reserved,consumed FROM billing_grants ORDER BY id'))!.rows;
    return counts;
  };
  const access = (enabled: boolean) => query('UPDATE user_access_policies SET can_generate_video=$2 WHERE user_id=$1', [user,enabled]);
  const seed = async (target: any, index: number, stage: string, type: string, status: string, parameters: Record<string, unknown>, version?: Record<string, unknown>) => {
    const id = randomUUID(), key = randomUUID(), item = target.items[index];
    await query('INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)', [id,workspace,item.sourceVideoId,type,status,key,JSON.stringify(parameters),user]);
    await query('INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,$6,$7,true)', [id,target.id,item.id,workspace,stage,stage==='generate'?1:0,item.revision]);
    if (version) await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)', [workspace,id,JSON.stringify(version)]);
    return { id,key };
  };
  try {
    await withTransaction(async c => {
      await c.query("INSERT INTO organizations(id,name) VALUES($1,'Access fixture')", [org]);
      await c.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Access workspace')", [workspace,org]);
      await c.query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Ordinary operator')", [user,user+'@test.invalid']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user,workspace]);
      await c.query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,false)', [user]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '1 month')", [org,user]);
      for (const [id,key,type,mime] of [[asset,'reference.mp4','video','video/mp4'],[picture,'cup.png','image','image/png']]) {
        await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,100,'ready')", [id,workspace,key,type,mime]);
      }
      await c.query("INSERT INTO video_materials(id,workspace_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,'Reference',5)", [video,workspace,asset]);
    });
    const config=randomUUID();
    await query("INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)",[org]);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret,key_suffix,enabled) VALUES($1,$2,'Mock native video','seedance-2.0-mini',$3::jsonb,'test',true)",[config,org,JSON.stringify(encryptSecret('mock-only-key'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)",[org,config]);
    token = (await createSession(user,workspace)).token;
    const created = await call('POST','/api/v1/recreation-sessions',{});
    const session = { id:created.id,...await call('PUT','/api/v1/recreation-sessions/'+created.id,{...created,name:'白色水杯',appearance:'白色杯身',facts:['容量500ml'],imageAssetIds:[picture]}) };
    batch = await call('POST','/api/v1/fission-batches',{sourceIds:[video],requestKey:randomUUID(),recreationSessionId:session.id});
    const path = '/api/v1/fission-batches/'+batch.id;
    const quote = (stage: string, requestKey = randomUUID(), status = 200, code?: string) => call('POST',path+'/plan',{stage,itemIds:[batch.items[0].id],requestKey},status,code);
    let script: any, videoPlan: any;
    const requestKey = randomUUID();

    await t.test('missing, expired and suspended subscriptions do not create quotes or tasks', async () => {
      await query('DELETE FROM billing_accounts WHERE organization_id=$1',[org]);
      let before = await snapshot();
      await quote('create',randomUUID(),403,'BILLING_ACCOUNT_REQUIRED');
      assert.deepEqual(await snapshot(),before);
      await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()-interval '1 day')", [org,user]);
      before = await snapshot();
      await quote('create',randomUUID(),403,'SUBSCRIPTION_EXPIRED');
      assert.deepEqual(await snapshot(),before);
      await query("UPDATE billing_accounts SET status='suspended' WHERE organization_id=$1", [org]);
      await quote('create',randomUUID(),403,'BILLING_SUSPENDED');
      assert.deepEqual(await snapshot(),before);
      assert.equal((await call('GET',path)).id,batch.id,'history remains readable without billing access');
      await query("UPDATE billing_accounts SET status='active',subscription_until=now()+interval '1 month' WHERE organization_id=$1", [org]);
    });
    await t.test('video-disabled operators can still request billed reference and script plans', async () => {
      const plan = await quote('create');
      assert.deepEqual(plan.specs.map((s:any)=>s.stage),['transcript','storyboard']);
      assert.equal(plan.maxCredits,0,'subscription confirmation must not require local credits');
      assert.ok(plan.specs.every((s:any)=>s.quote.required));
      script = plan.specs.find((s:any)=>s.stage==='storyboard').body.parameters;
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);
    });

    // Persist already-validated worker results; this permission test never invokes a model or storage.
    const reference = await seed(batch,0,'transcript','frame-analysis','succeeded',{workflowVersion:2,transcribeAudio:true},{
      analysisEvidence:{analysisBasis:'video-frames',audioAnalyzed:true,videoId:video,inputAssetId:asset,durationSeconds:5,frames:[{assetId:asset,timeSeconds:0},{assetId:asset,timeSeconds:4}],referenceCoverage:{mode:'visual-only',omittedSegments:1}},
      aiStructuredOutput:{scene:'Cup on desk',creativeMethod:{hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']},shots:[{visual:'Reference clip',sellingPoint:'Example',sourceStartSeconds:0,sourceEndSeconds:5}]},
    });
    const transcriptRevision = (await loadFissionReference(workspace,reference.id)).revision;
    await seed(batch,0,'storyboard','storyboard','succeeded',{...script,referenceAnalysisKey:reference.key},{
      ...script,adaptationPolicyVersion:1,analysisTaskId:reference.id,transcriptRevision,productBrief:{revision:session.revision},sourceContext:{videoId:video},factAuditVersion,
      aiStructuredOutput:{title:'Cup on desk',creativeConcept:'Office cup presentation',adaptationNotes:'Product details',adaptation:{strategyVersion:1,sourceDurationSeconds:5,targetDurationSeconds:5,coreObjective:'Show cup capacity',selectedFactIds:[1],retainedMethods:['demonstration'],omittedMethods:[{method:'hookPattern',reason:'time-budget'},{method:'pacing',reason:'time-budget'},{method:'conversion',reason:'time-budget'}],actionOutline:[{shotIndex:1,action:'Show white cup on desk'}]},shots:[{durationSeconds:5,visual:'White cup on a dark desk',videoPrompt:'A white cup standing on a dark office desk in soft window light',voiceover:'这只白色水杯，容量五百毫升。',sellingPoint:'容量500ml',factIds:[1]}]},
    });
    batch = await call('GET',path);
    assert.ok(batch.items[0].storyboardToken,batch.items[0].readiness);
    await query('UPDATE fission_batch_items SET storyboard_confirmation=$2 WHERE id=$1',[batch.items[0].id,batch.items[0].storyboardToken]);

    await t.test('video plan rejects disabled access before creating any billing operation', async () => {
      const before = await snapshot();
      await quote('generate',randomUUID(),403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),before);
    });
    await t.test('revocation blocks saved quote reads and commits without reserving credits', async () => {
      await access(true);
      videoPlan = await quote('generate',requestKey);
      assert.equal(videoPlan.total,1);
      await access(false);
      const before = await snapshot();
      await quote('generate',requestKey,403,'VIDEO_GENERATION_DISABLED');
      await call('POST',path+'/commit',{operationId:videoPlan.operationId},403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),before);
    });
    await t.test('subscription expiry and account suspension after quoting roll back the entire commit', async () => {
      await access(true);
      await query("UPDATE billing_accounts SET subscription_until=now()-interval '1 day' WHERE organization_id=$1",[org]);
      let before = await snapshot();
      await call('POST',path+'/commit',{operationId:videoPlan.operationId},403,'SUBSCRIPTION_EXPIRED');
      assert.deepEqual(await snapshot(),before);
      await query("UPDATE billing_accounts SET subscription_until=now()+interval '1 month' WHERE organization_id=$1",[org]);
      await query("UPDATE billing_accounts SET status='suspended' WHERE organization_id=$1",[org]);
      before = await snapshot();
      await call('POST',path+'/commit',{operationId:videoPlan.operationId},403,'BILLING_SUSPENDED');
      assert.deepEqual(await snapshot(),before);
      await query("UPDATE billing_accounts SET status='active' WHERE organization_id=$1",[org]);
    });
    await t.test('revocation does not break committed idempotency or read-only history', async () => {
      await access(true);
      batch = await call('POST',path+'/commit',{operationId:videoPlan.operationId});
      assert.equal(batch.items[0].tasks.filter((task:any)=>task.stage==='generate').length,1);
      await access(false);
      await query("UPDATE billing_accounts SET status='suspended' WHERE organization_id=$1",[org]);
      const before = await snapshot();
      await call('POST',path+'/commit',{operationId:videoPlan.operationId},403,'BILLING_SUSPENDED');
      await quote('generate',requestKey,403,'BILLING_SUSPENDED');
      await call('GET',path+'/history');
      await call('GET','/api/v1/creation-history');
      assert.deepEqual(await snapshot(),before);
      await query("UPDATE billing_accounts SET status='active' WHERE organization_id=$1",[org]);
      await call('POST',path+'/commit',{operationId:videoPlan.operationId});
      assert.equal((await quote('generate',requestKey)).committed,true);
      assert.deepEqual(await snapshot(),before,'idempotent replay must not create new work after video access is revoked');
    });
    const output = batch.items[0].tasks.find((task:any)=>task.stage==='generate');
    await t.test('confirmed video retries recheck permission and reuse only the original task', async () => {
      await query("UPDATE generation_tasks SET status='failed',error_code='VIDEO_DOWNLOAD_FAILED' WHERE id=$1",[output.id]);
      assert.equal((await query('SELECT count(*)::int AS n FROM subscription_task_confirmations WHERE task_id=$1',[output.id]))!.rows[0].n,1);
      const denied = await snapshot();
      await quote('retry',randomUUID(),403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),denied);
      await access(true);
      const key = randomUUID(), retry = await quote('retry',key);
      assert.equal(retry.specs[0].reuseReservation,true);
      assert.equal(retry.specs[0].retryTaskId,output.id);
      await access(false);
      const before = await snapshot();
      await quote('retry',key,403,'VIDEO_GENERATION_DISABLED');
      await call('POST',path+'/commit',{operationId:retry.operationId},403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),before);
      await access(true);
      let pending: Promise<any> | undefined;
      try {
        await withTransaction(async c => {
          const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          await c.query('UPDATE user_access_policies SET can_generate_video=false WHERE user_id=$1',[user]);
          pending = app.inject({method:'POST',url:path+'/commit',headers:{authorization:'Bearer '+token},payload:{operationId:retry.operationId}}).then(response=>response);
          let blocked = false;
          for (let attempt=0; attempt<100; attempt++) {
            blocked = Boolean((await query('SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1::int=ANY(pg_blocking_pids(pid))',[pid]))!.rowCount);
            if (blocked) break;
            await setTimeout(25);
          }
          assert.ok(blocked,'commit must wait for the concurrent policy update, after reading the old session permission');
        });
      } finally {
        if (pending) {
          const response = await pending;
          assert.equal(response.statusCode,403,response.body);
          assert.equal(response.json().error?.code,'VIDEO_GENERATION_DISABLED');
        }
      }
      assert.deepEqual(await snapshot(),before,'a stale session cannot bypass revocation after acquiring the policy lock');
      await access(true);
      await call('POST',path+'/commit',{operationId:retry.operationId});
      assert.equal((await query('SELECT retry_count FROM generation_tasks WHERE id=$1',[output.id]))!.rows[0].retry_count,1);
      assert.equal((await query('SELECT count(*)::int AS n FROM subscription_task_confirmations WHERE task_id=$1',[output.id]))!.rows[0].n,1);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations WHERE task_id=$1',[output.id]))!.rows[0].n,0);
    });
    await t.test('revoked retries preserve historical rejected-submission markers and billing state', async () => {
      await query("UPDATE generation_tasks SET status='failed',error_code='VIDEO_PROVIDER_HTTP_ERROR',error_message='提交视频镜头接口返回 HTTP 403' WHERE id=$1",[output.id]);
      await query("INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,1,1,'legacy-rejected')",[workspace,output.id]);
      const retry = await quote('retry');
      assert.equal(retry.specs.length,1,JSON.stringify(retry.skipped));
      await access(false);
      const before = await snapshot();
      await call('POST',path+'/commit',{operationId:retry.operationId},403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),before);
    });
    await t.test('script-only retries remain available but mixed video retries are rejected atomically', async () => {
      const second = randomUUID();
      await query("INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,'Other reference')",[second,workspace,asset]);
      const mixed = await call('POST','/api/v1/fission-batches',{sourceIds:[video,second],requestKey:randomUUID(),recreationSessionId:session.id,newBatch:true});
      await seed(mixed,0,'storyboard','storyboard','failed',{});
      await seed(mixed,1,'generate','product-video','failed',{});
      const mixedPath = '/api/v1/fission-batches/'+mixed.id;
      const before = await snapshot();
      await call('POST',mixedPath+'/plan',{stage:'retry',itemIds:mixed.items.map((item:any)=>item.id),requestKey:randomUUID()},403,'VIDEO_GENERATION_DISABLED');
      assert.deepEqual(await snapshot(),before);
      const scriptRetry = await call('POST',mixedPath+'/plan',{stage:'retry',itemIds:[mixed.items[0].id],requestKey:randomUUID()});
      assert.equal(scriptRetry.specs.length,1);
      assert.equal(scriptRetry.specs[0].body.type,'storyboard');
      assert.equal(scriptRetry.specs[0].quote.required,true);
      await call('POST',mixedPath+'/commit',{operationId:scriptRetry.operationId});
    });
  } finally {
    try { await app.close(); } finally { await dispose(); }
  }
});
