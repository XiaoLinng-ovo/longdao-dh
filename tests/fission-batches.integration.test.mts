import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';

test('persistent multi-source batches: independent drafts, review gates, atomic quota, serial dispatch and recovery', {
  skip: !process.env.DATABASE_URL, timeout:120000,
},async t=>{
  const dispose=await billingTestDatabase(),redis=process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app=buildApp();app.log.level='silent';
  const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),other=randomUUID(),image=randomUUID();
  const sources=[randomUUID(),randomUUID()],products=[randomUUID(),randomUUID()];
  let token='',otherToken='',batch:any;
  const call=async(method:'GET'|'POST'|'PATCH'|'PUT',url:string,payload?:unknown,expected=200,auth=token)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+auth},...(payload?{payload}:{})});
    assert.equal(r.statusCode,expected,r.body);return expected>=400?r.json():r.json().data;
  };
  try{
    await withTransaction(async c=>{
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Multi source regression']);
      await c.query("INSERT INTO enterprise_model_catalog(model,capabilities) VALUES('fixture-video',ARRAY['video_generation'])");
      await c.query(`INSERT INTO enterprise_ai_settings(organization_id,secret,bindings) VALUES($1,$2::jsonb,$3::jsonb)`,[org,JSON.stringify(encryptSecret('fixture-enterprise-key')),JSON.stringify({video_generation:'fixture-video'})]);
      for(const w of [workspace,other])await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[w,org,'Batch fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@test.invalid','Ordinary batch user']);
      for(const w of [workspace,other])await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,w]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','product.png','image','image/png',10,'ready')",[image,workspace]);
      for(const [i,id] of sources.entries()){
        const asset=randomUUID();
        const brief={name:'Product '+i,facts:['Fact '+i],appearance:'White cup',imageAssetIds:[image],revision:'product-revision-'+i};
        await c.query("INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)",[products[i],workspace,'Product '+i,JSON.stringify({fissionProductBrief:brief})]);
        await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',10,'ready')",[asset,workspace,id+'.mp4']);
        await c.query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)",[id,workspace,products[i],asset,'Source '+i]);
      }
    });
    token=(await createSession(user,workspace)).token;otherToken=(await createSession(user,other)).token;
    await t.test('new entries never import unowned legacy drafts; only explicit history reads resume edits',async()=>{
      const sourceIds=[sources[0]],legacy={sourceVideoId:sources[0],sourceProductId:products[0],frameIndex:3,analysisByFrame:{'0':{hook:'old draft'}}};
      const first=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:'legacy-first',legacy,legacyCount:4});
      assert.equal(first.items[0].draft.frameIndex,undefined);assert.equal(first.items[0].count,1);
      const saved=await call('PATCH','/api/v1/fission-batches/'+first.id+'/items/'+first.items[0].id,{revision:first.items[0].revision,draft:{frameIndex:7}});
      const restored=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:'legacy-restore',legacy,legacyCount:4});
      assert.notEqual(restored.id,first.id);assert.equal(restored.items[0].draft.frameIndex,undefined);
      const history=await call('GET','/api/v1/fission-batches/'+first.id);
      assert.equal(history.items[0].draft.frameIndex,7);assert.equal(history.items[0].revision,saved.items[0].revision);
      const fresh=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:'legacy-new',newBatch:true,legacy,legacyCount:4});
      assert.notEqual(fresh.id,first.id);assert.equal(fresh.items[0].draft.frameIndex,undefined);assert.equal(fresh.items[0].count,1);assert.equal(fresh.items[0].tasks.length,0);
      await query('UPDATE fission_batches SET deleted_at=now() WHERE id=ANY($1::uuid[])',[[first.id,fresh.id]]);
      const afterDelete=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:'legacy-after-delete',legacy,legacyCount:4});
      assert.notEqual(afterDelete.id,first.id);assert.equal(afterDelete.items[0].draft.frameIndex,undefined);assert.equal(afterDelete.items[0].count,1);
      await query('UPDATE fission_batches SET archived_at=now() WHERE id=$1',[afterDelete.id]);
      const afterArchive=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:'legacy-after-archive',legacy,legacyCount:4});
      assert.notEqual(afterArchive.id,afterDelete.id);assert.equal(afterArchive.items[0].draft.frameIndex,undefined);assert.equal(afterArchive.items[0].count,1);
    });

    batch=await call('POST','/api/v1/fission-batches',{sourceIds:[sources[0],sources[1],sources[0]],requestKey:'restore-key'});
    assert.equal(batch.items.length,2);assert.deepEqual(batch.items.map((i:any)=>i.sourceVideoId),sources);
    assert.equal(batch.planned,2);assert.deepEqual(batch.items.map((i:any)=>i.count),[1,1]);
    const prefix='/api/v1/fission-batches/'+batch.id;
    await t.test('entry identity is idempotent but identical selections never share another entry or owner',async()=>{
      const peer=randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[peer,peer+'@test.invalid','Peer operator']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[peer,workspace]);
      const peerToken=(await createSession(peer,workspace)).token;
      const payload={sourceIds:sources,requestKey:'concurrent-entry'};
      const [first,repeated]=await Promise.all([call('POST','/api/v1/fission-batches',payload),call('POST','/api/v1/fission-batches',payload)]);
      assert.equal(first.id,repeated.id);assert.notEqual(first.id,batch.id);
      const fresh=await call('POST','/api/v1/fission-batches',{...payload,requestKey:'another-entry'});
      assert.notEqual(fresh.id,first.id);assert.ok(fresh.items.every((i:any)=>i.tasks.length===0&&!i.draft.storyboardOutput));
      const peerBatch=await call('POST','/api/v1/fission-batches',payload,200,peerToken);
      assert.notEqual(peerBatch.id,first.id);
      await call('GET',prefix,undefined,404,peerToken);
      await call('PATCH',prefix+'/items/'+batch.items[0].id,{revision:1,draft:{requiredFacts:['foreign draft']}},404,peerToken);
      await call('POST',prefix+'/plan',{stage:'prepare',itemIds:[batch.items[0].id],requestKey:randomUUID()},404,peerToken);
      await call('POST','/api/v1/fission-batches',{...payload,sourceIds:[sources[0]]},409);
      await call('POST','/api/v1/fission-batches',payload,404,otherToken);
      const foreignOrg=randomUUID(),foreignWorkspace=randomUUID();
      await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[foreignOrg,'Separate enterprise']);
      await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[foreignWorkspace,foreignOrg,'Separate enterprise workspace']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[peer,foreignWorkspace]);
      await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[foreignOrg,peer]);
      const foreignToken=(await createSession(peer,foreignWorkspace)).token;
      await call('GET',prefix,undefined,404,foreignToken);
      await call('PATCH',prefix+'/items/'+batch.items[0].id,{revision:1,draft:{requiredFacts:['cross-enterprise draft']}},404,foreignToken);
      await call('POST',prefix+'/plan',{stage:'prepare',itemIds:[batch.items[0].id],requestKey:randomUUID()},404,foreignToken);
      await call('POST','/api/v1/fission-batches',payload,404,foreignToken);
      const before=(await query('SELECT count(*)::int AS n FROM fission_batches'))!.rows[0].n;
      const stale=await app.inject({method:'POST',url:'/api/v1/fission-batches',headers:{authorization:'Bearer '+peerToken,'x-expected-user-id':user,'x-expected-workspace-id':workspace},payload:{sourceIds:sources,requestKey:'stale-tab'}});
      assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().error.code,'SESSION_CONTEXT_CHANGED');
      const cookie=await app.inject({method:'POST',url:'/api/v1/fission-batches',headers:{cookie:'ld_session='+peerToken,origin:'http://localhost:5173'},payload:{sourceIds:sources,requestKey:'legacy-cookie-page'}});
      assert.equal(cookie.statusCode,409,cookie.body);assert.equal(cookie.json().error.code,'SESSION_CONTEXT_REQUIRED');
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_batches'))!.rows[0].n,before);
    });
    for(const item of batch.items){
      const stored=(await query('SELECT metadata FROM products WHERE id=$1',[item.productId]))!.rows[0].metadata.fissionProductBrief;
      await call('PUT',prefix+'/items/'+item.id+'/product-brief',{prohibitedClaims:'',...stored,expectedRevision:item.draft.productBrief?.revision??null});
    }
    batch=await call('GET',prefix);
    const specPath='/api/v1/fission-pipeline/video-config';
    await call('PUT',specPath,{durationSeconds:60,size:'1280x720'});
    await t.test('an active zero-balance subscription can plan work without fees',async()=>{
      const result=await call('POST',prefix+'/plan',{stage:'prepare',itemIds:batch.items.map((i:any)=>i.id),requestKey:'zero-balance'});
      assert.equal(result.maxCredits,0);assert.equal(result.costBreakdown.platformCharge,0);
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,0);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
    });
    await t.test('only the original request key is idempotent, source access stays private, and all methods require authentication',async()=>{
      assert.equal((await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'restore-key'})).id,batch.id);
      assert.notEqual((await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'another-key'})).id,batch.id);
      await call('GET',prefix,undefined,404,otherToken);
      await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'foreign'},404,otherToken);
      const r=await app.inject({method:'GET',url:prefix});assert.equal(r.statusCode,401);
    });
    await t.test('per-item drafts and count changes are isolated and revision checked',async()=>{
      const a=batch.items[0],b=batch.items[1];
      batch=await call('PATCH',prefix+'/items/'+a.id,{revision:a.revision,draft:{analysisByFrame:{'0':{hook:'A saved draft'}}}});
      assert.equal(batch.items[0].draft.analysisByFrame['0'].hook,'A saved draft');
      assert.equal(batch.items[1].revision,b.revision);assert.equal(batch.items[1].draft.analysisByFrame,undefined);
      await call('PATCH',prefix+'/items/'+a.id,{revision:a.revision,draft:{analysisByFrame:{}}},409);
      batch=await call('PATCH',prefix+'/items/'+b.id,{revision:b.revision,count:2});
      assert.equal(batch.planned,3);
      const denied=await call('POST',prefix+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
      assert.equal(denied.specs.length,0);assert.equal(denied.skipped.length,2);
    });
    let prepared:any;
    await t.test('prepare plans do not dispatch until confirmed and commit is idempotent',async()=>{
      prepared=await call('POST',prefix+'/plan',{stage:'prepare',itemIds:batch.items.map((i:any)=>i.id),requestKey:'prepare'});
      assert.equal(prepared.specs.length,4);
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,0);
      batch=await call('POST',prefix+'/commit',{operationId:prepared.operationId});
      assert.equal(batch.items.flatMap((i:any)=>i.tasks).length,4);
      await call('POST',prefix+'/commit',{operationId:prepared.operationId});
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,4);
      assert.equal((await query("SELECT count(*)::int AS n FROM outbox_events WHERE event_type='generation.requested'"))!.rows[0].n,0);
    });
    await t.test('pause and serial dispatch survive fresh reads and do not launch all children',async()=>{
      await call('POST',prefix+'/control',{action:'pause'});
      assert.deepEqual(await dispatchFissionBatches(),[]);
      await call('POST',prefix+'/control',{action:'resume'});
      assert.equal((await dispatchFissionBatches()).length,1);
      assert.deepEqual(await dispatchFissionBatches(),[]);
      const launched=(await query('SELECT task_id FROM fission_batch_tasks WHERE dispatched'))!.rows[0].task_id;
      await query("UPDATE generation_tasks SET status='failed',error_code='AI_PROVIDER_HTTP_ERROR',error_message='fixture failure',timeout_seconds=43200,max_retries=0 WHERE id=$1",[launched]);
      assert.equal((await dispatchFissionBatches()).length,1,'one failure must not block other queued work');
      await call('POST',prefix+'/control',{action:'retry'},409);
      const otherTask=(await query("SELECT task_id FROM fission_batch_tasks WHERE dispatched AND task_id<>$1",[launched]))!.rows[0].task_id;
      await query("UPDATE generation_tasks SET status='failed',error_code='AI_PROVIDER_HTTP_ERROR' WHERE id=$1",[otherTask]);
      const retryPlan=await call('POST',prefix+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:'retry-confirm'});
      const retry=await call('POST',prefix+'/commit',{operationId:retryPlan.operationId});
      const saved=retry.items.flatMap((i:any)=>i.tasks).find((j:any)=>j.id===launched);
      assert.equal(saved.status,'queued');
      const retried=(await query('SELECT retry_count,timeout_seconds,max_retries FROM generation_tasks WHERE id=$1',[launched]))!.rows[0];
      assert.equal(retried.retry_count,1);
      assert.equal(retried.timeout_seconds,1800,'legacy analysis timeouts must be normalized on retry');
      assert.equal(retried.max_retries,3,'analysis tasks must remain automatically retryable');
      await call('POST','/api/v1/generation-tasks/'+launched+'/retry',{},409);
    });
    // Persist minimal truthful analysis evidence and review records without external AI calls.
    for(const i of batch.items){
      for(const task of i.tasks){
        const transcript={model:'fixture',segments:[{start:0,end:1,text:'A fixture speech'}]};
        const params=task.stage==='analysis'?{aiStructuredOutput:{scene:'Fixture frame'}}:{aiStructuredOutput:{creativeMethod:{hookPattern:'Question'}},analysisEvidence:{audioAnalyzed:true,asrTranscript:transcript,transcript,durationSeconds:2,transcriptReviewRequired:true}};
        const v=(await query("INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb) RETURNING id",[workspace,task.id,JSON.stringify(params)]))!.rows[0];
        await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
        if(task.stage==='transcript')await query('INSERT INTO fission_transcript_reviews(workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by) VALUES($1,$2,$3,$4::jsonb,$5)',[workspace,task.id,v.id,JSON.stringify(transcript),user]);
      }
    }
    await t.test('confirmed speech allows storyboard planning, while video generation still requires separate storyboard confirmation',async()=>{
      const plan=await call('POST',prefix+'/plan',{stage:'storyboard',itemIds:batch.items.map((i:any)=>i.id),requestKey:'boards'});
      assert.equal(plan.specs.length,2,JSON.stringify(plan.skipped));
      batch=await call('POST',prefix+'/commit',{operationId:plan.operationId});
      for(const i of batch.items){
        const speech=i.tasks.find((j:any)=>j.stage==='transcript'),board=i.tasks.find((j:any)=>j.stage==='storyboard');
        const review=(await query('SELECT id FROM fission_transcript_reviews WHERE analysis_task_id=$1',[speech.id]))!.rows[0];
        const params={renderMode:'ai-original',analysisTaskId:speech.id,transcriptRevision:review.id,sourceContext:{videoId:i.sourceVideoId},productBrief:{revision:i.draft.productBrief.revision},
          aiStructuredOutput:{variants:Array.from({length:i.count},(_,index)=>({title:'Version '+index,shots:[{visual:'Fixture '+index}]}))}};
        await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)',[workspace,board.id,JSON.stringify(params)]);
        await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[board.id]);
      }
      const denied=await call('POST',prefix+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:'unconfirmed'});
      assert.equal(denied.specs.length,0);assert.equal(denied.skipped.length,2);
      batch=await call('GET',prefix);
      for(const i of batch.items)batch=await call('POST',prefix+'/confirm-storyboard',{itemId:i.id,token:i.storyboardToken});
    });
    await t.test('A one-version plus B two-version plan reserves three 60-second landscape outputs atomically',async()=>{
      const plan=await call('POST',prefix+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:'videos'});
      assert.equal(plan.total,3);assert.equal(plan.durationSeconds,60);assert.equal(plan.size,'1280x720');assert.equal(plan.maxCredits,0);
      await call('PUT',specPath,{durationSeconds:60,size:'720x1280'});
      const stale=await call('POST',prefix+'/commit',{operationId:plan.operationId},409);
      assert.equal(stale.error.code,'BATCH_PLAN_CHANGED');
      await call('PUT',specPath,{durationSeconds:60,size:'1280x720'});
      batch=await call('POST',prefix+'/commit',{operationId:plan.operationId});
      const jobs=(await query("SELECT g.parameters,bt.variant,bt.item_id FROM generation_tasks g JOIN fission_batch_tasks bt ON g.id=bt.task_id WHERE bt.stage='generate' ORDER BY bt.item_id,bt.variant"))!.rows;
      assert.equal(jobs.length,3);assert.ok(jobs.every(j=>j.parameters.durationSeconds===60&&j.parameters.size==='1280x720'&&j.parameters.count===1));
      assert.deepEqual(jobs.map(j=>j.parameters.storyboardVariantIndex).sort(),[0,0,1]);
      const confirmed=(await query("SELECT count(*)::int AS count FROM subscription_task_confirmations r JOIN fission_batch_tasks bt ON bt.task_id=r.task_id WHERE bt.stage='generate'"))!.rows[0];
      assert.deepEqual(confirmed,{count:3});
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);
      await call('POST',prefix+'/commit',{operationId:plan.operationId});
      assert.equal((await query("SELECT count(*)::int AS n FROM fission_batch_tasks WHERE stage='generate'"))!.rows[0].n,3);
    });
    await t.test('stop cancels only undispatched work and releases its reserved quota',async()=>{
      const launched=await dispatchFissionBatches();assert.equal(launched.length,1);
      await call('POST',prefix+'/control',{action:'stop'});
      const states=(await query("SELECT g.status,bt.dispatched FROM generation_tasks g JOIN fission_batch_tasks bt ON g.id=bt.task_id WHERE bt.stage='generate'"))!.rows;
      assert.equal(states.filter(s=>s.status==='cancelled').length,2);assert.equal(states.filter(s=>s.status==='queued').length,1);
      assert.deepEqual(await dispatchFissionBatches(),[]);
      await call('POST',prefix+'/control',{action:'resume'},409);
      assert.equal((await query("SELECT count(*)::int AS n FROM billing_ledger WHERE organization_id=$1",[org]))!.rows[0].n,0);
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[launched[0]]);
    });
    await t.test('subscription batches confirm as one serial group and failed tasks resume without fees',async()=>{

      const paid=await call('POST','/api/v1/fission-batches',{sourceIds:[...sources].reverse(),requestKey:'paid-batch'});
      const path='/api/v1/fission-batches/'+paid.id;
      const p=await call('POST',path+'/plan',{stage:'prepare',itemIds:paid.items.map((i:any)=>i.id),requestKey:'paid-prepare'});
      assert.equal(p.maxCredits,0);
      const submitted=await call('POST',path+'/commit',{operationId:p.operationId});
      assert.equal(submitted.items.flatMap((i:any)=>i.tasks).length,4);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger WHERE organization_id=$1',[org]))!.rows[0].n,0);
      const failed=submitted.items[0].tasks.find((j:any)=>j.stage==='analysis');
      await query("UPDATE generation_tasks SET status='failed',error_code='SOURCE_VIDEO_FILE_REQUIRED' WHERE id=$1",[failed.id]);
      assert.equal((await query('SELECT count(*)::int AS n FROM subscription_task_confirmations WHERE task_id=$1',[failed.id]))!.rows[0].n,1);
      // Finish the other fixture tasks explicitly to permit retry planning for that item.
      for(const j of submitted.items.flatMap((i:any)=>i.tasks).filter((j:any)=>j.id!==failed.id))await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[j.id]);
      const retry=await call('POST',path+'/plan',{stage:'retry',itemIds:[submitted.items[0].id],requestKey:'paid-retry'});
      assert.equal(retry.maxCredits,0);assert.equal(retry.specs.length,1);
      assert.equal((await query("SELECT count(*)::int AS n FROM fission_batch_tasks WHERE batch_id=$1",[paid.id]))!.rows[0].n,4,'quoting alone cannot submit another task');
      const resumed=await call('POST',path+'/commit',{operationId:retry.operationId});
      const newTask=resumed.items[0].tasks.find((j:any)=>j.stage==='analysis');
      assert.equal(newTask.id,failed.id);assert.equal(newTask.status,'queued');
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations WHERE task_id=$1',[newTask.id]))!.rows[0].n,0);
      await call('POST',path+'/commit',{operationId:retry.operationId});
      assert.equal((await query("SELECT count(*)::int AS n FROM fission_batch_tasks WHERE batch_id=$1",[paid.id]))!.rows[0].n,4);
    });
    await t.test('new batches are explicit and historical aliases restore without losing ordering',async()=>{
      await query("UPDATE video_materials SET metadata=metadata||'{\"originalSourceId\":\"legacy-source-a\"}'::jsonb WHERE id=$1",[sources[0]]);
      const aliased=await call('POST','/api/v1/fission-batches',{sourceIds:['legacy-source-a',sources[1]],requestKey:'alias-restoration'});
      assert.notEqual(aliased.id,batch.id);assert.deepEqual(aliased.items.map((i:any)=>i.sourceVideoId),sources);
      const newer=await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'next-batch',newBatch:true});
      assert.notEqual(newer.id,batch.id);assert.deepEqual(newer.items.map((i:any)=>i.count),[1,1]);
      const repeat=await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'next-batch',newBatch:true});assert.equal(repeat.id,newer.id);
      const reload=await call('POST','/api/v1/fission-batches',{sourceIds:sources,requestKey:'reload-latest'});assert.notEqual(reload.id,newer.id);
    });
  }finally{
    await app.close();await dispose();if(redis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=redis;
  }
});
