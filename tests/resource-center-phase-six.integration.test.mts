import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { outboxTopics, outboxEventTypes } from '../apps/server/src/infrastructure/outbox/events.ts';
import { archiveCompletedGeneration } from '../apps/server/src/modules/resource-center-service.ts';
import { legacyGenerationPlaceholder as archiveGenerationTask } from './resource-legacy-fixture.mts';
import { billingTestDatabase } from './billing-test-database.mts';

test('resource phase six: personal diagnosis and non-billing index repair',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const org=randomUUID(),ws=randomUUID(),foreign=randomUUID(),owner=randomUUID(),peer=randomUUID(),reviewer=randomUUID();
  const tokens=new Map<string,string>();
  const api=async(method:string,path:string,body?:unknown,user=owner,status=200)=>{
    const response=await app.inject({method:method as 'GET',url:'/api/v1/resource-center/'+path,
      headers:tokens.has(user)?{authorization:'Bearer '+tokens.get(user)}:{},...(body===undefined?{}:{payload:body})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  const task=async(user=owner,workspace=ws,type='product-video')=>{
    const id=randomUUID();await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key)
      VALUES($1::uuid,$2,$3,$4,'failed',$1::text)`,[id,workspace,user,type]);return id;
  };
  const output=async(id:string,type='video',status='ready')=>{
    const asset=randomUUID();await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
      VALUES($1::uuid,$2,'fixture',$1::text,$3,$4,100,$5)`,[asset,ws,type,type==='video'?'video/mp4':'audio/mpeg',status]);
    const version=(await query('SELECT COALESCE(max(version),0)+1 AS v FROM generation_versions WHERE task_id=$1',[id]))!.rows[0].v;
    await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,$3,$4)',[ws,id,version,[asset]]);return asset;
  };
  const event=async(id:string)=>{const eventId=randomUUID();await query(`INSERT INTO outbox_events(id,workspace_id,topic,event_type,payload,status,attempts,last_error)
    VALUES($1,$2,$3,$4,$5,'dead',5,'SECRET_PROVIDER_TOKEN')`,[eventId,ws,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested,JSON.stringify({taskId:id})]);return eventId;};
  const counts=async()=>Object.fromEntries(await Promise.all(['generation_tasks','billing_ledger','assets','resource_items','resource_item_sources','audit_logs','outbox_events'].map(async table=>[table,(await query('SELECT count(*)::int AS n FROM '+table))!.rows[0].n])));
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Phase six QA']);
    for(const id of [ws,foreign])await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'QA']);
    for(const [id,role] of [[owner,'brand_operator'],[peer,'brand_operator'],[reviewer,'reviewer']]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@fixture.invalid','QA']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,ws,role]);tokens.set(id,(await createSession(id,ws)).token);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,owner]);
    const mine=await task(),other=await task(peer),remote=await task(owner,foreign),internal=await task(owner,ws,'storyboard');
    const video=await output(mine);await output(mine,'audio');await output(mine,'video','rejected');
    const dead=await event(mine);
    await t.test('diagnosis is read-only, private and excludes internal/unready outputs and secret errors',async()=>{
      const before=await counts(),health=await api('GET','health');
      assert.deepEqual(health.generation,{tasks:1,missingSources:1,exhaustedTasks:1,missingOutputTasks:0});
      const page=await api('GET','health/issues?kind=generation');assert.equal(page.items.length,1);assert.equal(page.items[0].id,mine);assert.equal(page.items[0].attempts,5);
      assert.ok(!JSON.stringify(page).includes('SECRET'));assert.deepEqual(await counts(),before);
      assert.equal((await api('GET','health',undefined,peer)).generation.tasks,0);
      for(const id of [other,remote,internal,randomUUID()])await api('POST','generation/'+id+'/repair',{},owner,404);
      await api('GET','health',undefined,'anonymous',401);
      await api('POST','generation/'+mine+'/repair',{},reviewer,403);
      assert.deepEqual(await counts(),before);
    });
    await t.test('explicit repair archives only final video, clears dead queue, preserves task and billing, and is idempotent',async()=>{
      const before=await counts(),original=(await query('SELECT * FROM generation_tasks WHERE id=$1',[mine]))!.rows[0];
      assert.deepEqual(await api('POST','generation/'+mine+'/repair',{}),{taskId:mine,repaired:true});
      const after=await counts();for(const name of ['generation_tasks','billing_ledger','assets'])assert.equal(after[name],before[name]);
      assert.equal(after.resource_item_sources-before.resource_item_sources,1);
      assert.deepEqual((await query('SELECT * FROM generation_tasks WHERE id=$1',[mine]))!.rows[0],original);
      const e=(await query('SELECT status,last_error FROM outbox_events WHERE id=$1',[dead]))!.rows[0];assert.deepEqual(e,{status:'published',last_error:null});
      assert.equal((await api('GET','health')).generation.tasks,0);
      const ready=await api('GET','items?category=ai-video');assert.equal(ready.items[0].assetId,video);
      await api('POST','generation/'+mine+'/repair',{});assert.equal((await counts()).resource_item_sources,after.resource_item_sources);
      assert.equal((await query(`SELECT count(*)::int AS n FROM audit_logs WHERE action='resource.generation.repair' AND actor_user_id=$1`,[owner]))!.rows[0].n,2);
    });
    await t.test('hidden state and personal names survive repair and hidden tasks pass diagnosis',async()=>{
      const hidden=await task();const placeholder=await withTransaction(c=>archiveGenerationTask(c,ws,hidden));
      await query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override,hidden_at) VALUES($1,$2,$3,'我的任务名称',now())`,[ws,owner,placeholder]);
      assert.equal((await api('GET','health')).generation.tasks,0);
      const asset=await output(hidden);assert.equal((await api('GET','health')).generation.missingSources,1);
      await api('POST','generation/'+hidden+'/repair',{});
      assert.equal((await api('GET','health')).generation.tasks,0);
      assert.equal((await api('GET','items?category=ai-video')).items.some((row:any)=>row.assetId===asset),false);
      const stored=(await query('SELECT title_override,hidden_at FROM resource_user_state WHERE resource_id=$1',[placeholder]))!.rows[0];
      assert.equal(stored.title_override,'我的任务名称');assert.ok(stored.hidden_at);
    });
    await t.test('keyset pages are bounded/disjoint and parameters are validated',async()=>{
      for(let i=0;i<4;i++){const id=await task();await output(id);}
      const one=await api('GET','health/issues?kind=generation&pageSize=2');assert.equal(one.items.length,2);assert.ok(one.pageInfo.hasMore);
      const two=await api('GET','health/issues?kind=generation&pageSize=2&after='+one.pageInfo.nextCursor);
      assert.equal(two.items.length,2);assert.equal(new Set([...one.items,...two.items].map((row:any)=>row.id)).size,4);
      for(const path of ['health/issues?kind=x','health/issues?kind=generation&pageSize=51','health/issues?kind=generation&after=not-a-uuid'])await api('GET',path,undefined,owner,400);
      assert.equal((await api('GET','health/issues?kind=generation&workspaceId='+foreign)).items.length,4);
      await api('POST','generation/'+mine+'/repair',[],owner,400);
    });
    await t.test('snapshot diagnosis uses personal frozen records and keeps missing data distinct from failures',async()=>{
      const snapshot=async(user:string)=>{const id=randomUUID();await query(`INSERT INTO selection_snapshots(id,workspace_id,created_by,name,product_ids,filters) VALUES($1,$2,$3,'归档测试快照','{}','{}')`,[id,ws,user]);return id;};
      const mine=await snapshot(owner),theirs=await snapshot(peer);
      for(const [id,status] of [[mine,'failed'],[mine,'missing'],[mine,'pending'],[theirs,'failed']])await query(`INSERT INTO selection_snapshot_items(snapshot_id,product_snapshot,source_slot,archive_status) VALUES($1,'{}',$2,$3)`,[id,status,status]);
      const before=await counts(),health=await api('GET','health');assert.deepEqual(health.snapshots,{snapshots:1,failed:1,missing:1,pending:1});
      const page=await api('GET','health/issues?kind=snapshot');assert.equal(page.items.length,1);assert.equal(page.items[0].id,mine);assert.deepEqual(await counts(),before);
    });
    await t.test('failed projection rolls back sources, audit and event publication together',async()=>{
      const id=await task();await output(id);const e=await event(id),before=await counts();
      await query(`CREATE FUNCTION phase_six_index_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture index failure'; END $$`);
      await query('CREATE TRIGGER phase_six_fail BEFORE INSERT ON resource_item_sources FOR EACH ROW EXECUTE FUNCTION phase_six_index_failure()');
      try {await api('POST','generation/'+id+'/repair',{},owner,500);}finally{await query('DROP TRIGGER phase_six_fail ON resource_item_sources');await query('DROP FUNCTION phase_six_index_failure()');}
      assert.deepEqual(await counts(),before);assert.equal((await query('SELECT status FROM outbox_events WHERE id=$1',[e]))!.rows[0].status,'dead');
    });
    await t.test('concurrent repairs and background archive converge without duplicate sources',async()=>{
      const id=await task();await output(id);await event(id);
      await Promise.all([api('POST','generation/'+id+'/repair',{}),api('POST','generation/'+id+'/repair',{}),withTransaction(c=>archiveCompletedGeneration(c,ws,id))]);
      assert.equal((await query(`SELECT count(*)::int AS n FROM resource_item_sources WHERE source_id=$1 AND source_type='generation'`,[id]))!.rows[0].n,1);
    });
  }finally{await app.close();await dispose();}
});

