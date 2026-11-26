import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {buildApp} from '../apps/server/src/app.ts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {archiveCompletedGeneration} from '../apps/server/src/modules/resource-center-service.ts';
import {applyResourceBackfill,previewResourceBackfill} from '../apps/server/src/modules/resource-center-backfill.ts';
import {billingTestDatabase} from './billing-test-database.mts';
import {legacyGenerationPlaceholder} from './resource-legacy-fixture.mts';

test('task/resource separation: real outputs only, private discovery, no paid regeneration',
  {skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const org=randomUUID(),ws=randomUUID(),foreign=randomUUID(),owner=randomUUID(),peer=randomUUID();
  const tokens=new Map<string,string>();
  const api=async(method:string,path:string,payload?:unknown,user=owner,status=200)=>{
    const response=await app.inject({method:method as 'GET',url:'/api/v1/resource-center/'+path,
      headers:{authorization:'Bearer '+tokens.get(user)},...(payload===undefined?{}:{payload})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  const task=async(status='failed',user=owner,workspace=ws)=>{
    const id=randomUUID();await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key)
      VALUES($1::uuid,$2,$3,'product-video',$4,$1::text)`,[id,workspace,user,status]);return id;
  };
  const output=async(id:string,metadata={},status='ready')=>{
    const asset=randomUUID();await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
      VALUES($1::uuid,$2,'fixture',$1::text,'video','video/mp4',100,$3,$4)`,[asset,ws,status,metadata]);
    const version=(await query('SELECT COALESCE(max(version),0)+1 AS v FROM generation_versions WHERE task_id=$1',[id])).rows[0].v;
    await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,$3,$4)',[ws,id,version,[asset]]);return asset;
  };
  const archive=(id:string)=>withTransaction(c=>archiveCompletedGeneration(c,ws,id));
  const fingerprint=async()=>{
    const result:Record<string,unknown>={};
    for(const table of ['generation_tasks','generation_versions','assets','fission_original_shots','original_shot_attempts','billing_ledger'])
      result[table]=(await query(`SELECT md5(COALESCE(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) AS hash FROM ${table} t`)).rows[0].hash;
    return result;
  };
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Separation QA']);
    for(const id of [ws,foreign])await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'QA']);
    for(const user of [owner,peer]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@fixture.invalid','QA']);
      await query(`INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')`,[user,ws]);
      tokens.set(user,(await createSession(user,ws)).token);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,owner]);
    await t.test('every no-output state and legacy placeholder is absent from list/count/detail/selection',async()=>{
      for(const status of ['queued','running','failed','cancelled','succeeded']){
        const id=await task(status),placeholder=await withTransaction(c=>legacyGenerationPlaceholder(c,ws,id));
        assert.deepEqual(await archive(id),[]);
        await api('GET','items/'+placeholder,undefined,owner,404);
        const resolved=await app.inject({method:'POST',url:'/api/v1/resource-center/resolve',headers:{authorization:'Bearer '+tokens.get(owner)},
          payload:{resourceIds:[placeholder],purpose:'reference-image'}});
        assert.equal(resolved.statusCode,404,resolved.body);
        assert.equal((await api('GET','generation/'+id)).outputState,status==='succeeded'?'missing':'none');
      }
      assert.equal((await api('GET','items?category=ai-video')).total,0);
      assert.equal((await api('GET','items?status=failed')).total,0);
      assert.equal((await api('GET','summary')).categories['ai-video'],0);
      assert.equal((await api('GET','health')).generation.missingOutputTasks,1);
    });
    let partial:string,asset:string,resource:string;
    await t.test('valid partial outputs survive failed/cancelled tasks and all resource counts agree',async()=>{
      partial=await task();asset=await output(partial,{variantIndex:2});
      await query(`UPDATE generation_tasks SET error_message='SECRET_PROVIDER_TOKEN' WHERE id=$1`,[partial]);
      [resource]=await archive(partial);
      const page=await api('GET','items?category=ai-video&generationTaskId='+partial);
      assert.equal(page.total,1);assert.equal(page.items[0].assetId,asset);assert.equal(page.items[0].taskStatus,'failed');
      assert.equal(page.items[0].permittedActions.download,true);assert.ok(!JSON.stringify(page).includes('SECRET'));
      assert.equal((await api('GET','summary')).categories['ai-video'],1);
      let generation=await api('GET','generation/'+partial);assert.equal(generation.savedCount,1);assert.equal(generation.outputState,'saved');
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[partial]);
      assert.deepEqual(await archive(partial),[resource]);
      generation=await api('GET','generation/'+partial);assert.equal(generation.items[0].status,'ready');
    });
    await t.test('internal shots and invalid outputs cannot be published even if accidentally linked as versions',async()=>{
      const id=await task();await output(id,{kind:'ai-original-shot'});await output(id,{artifactRole:'checkpoint'});await output(id,{},'rejected');
      await output(id,{mediaValidation:{version:1,status:'failed'}});
      const ingest=await output(id,{requiresIngest:true});await query('UPDATE assets SET byte_size=0 WHERE id=$1',[ingest]);
      assert.deepEqual(await archive(id),[]);
      assert.equal((await api('GET','items?generationTaskId='+id)).total,0);
      const preview=await withTransaction(c=>previewResourceBackfill(c,ws));
      assert.ok(preview.sources.every(row=>row.source!=='generation-task'));
    });
    await t.test('hidden outputs are saved, not missing; repeat repairs preserve personal metadata',async()=>{
      await api('PATCH','items/'+resource,{title:'保留我的成片名称'});
      await api('POST','manage',{ids:[resource],action:'hide'});
      const before=await fingerprint();await api('POST','generation/'+partial+'/repair',{});await api('POST','generation/'+partial+'/repair',{});
      assert.deepEqual(await fingerprint(),before);
      const generation=await api('GET','generation/'+partial);assert.equal(generation.items.length,0);assert.equal(generation.savedCount,1);assert.equal(generation.outputState,'saved');
      assert.equal((await api('GET','items/'+resource+'?visibility=hidden')).title,'保留我的成片名称');
      await api('POST','manage',{ids:[resource],action:'restore'});
    });
    await t.test('success without output is diagnosed, never fixed by creating a placeholder',async()=>{
      const id=await task('succeeded'),before=await fingerprint();
      const issues=await api('GET','health/issues?kind=generation');assert.ok(issues.items.find((row:any)=>row.id===id)?.outputMissing);
      await api('POST','generation/'+id+'/repair',{},owner,409);assert.deepEqual(await fingerprint(),before);
      assert.equal((await api('GET','items?generationTaskId='+id)).total,0);
    });
    await t.test('known missing files remain resource anomalies but cannot be downloaded',async()=>{
      await query(`INSERT INTO resource_object_checks(workspace_id,asset_id,bucket,object_key,expected_bytes,status,checked_at)
        SELECT workspace_id,id,bucket,object_key,byte_size,'missing',now() FROM assets WHERE id=$1`,[asset]);
      const item=await api('GET','items/'+resource);assert.equal(item.status,'unavailable');assert.equal(item.permittedActions.download,false);
      assert.equal((await api('GET','generation/'+partial)).outputState,'unavailable');assert.deepEqual(await archive(partial),[]);
    });
    await t.test('backfill and indexing never create new placeholders, charge, or mutate protected execution data',async()=>{
      const before=await fingerprint(),placeholders=(await query('SELECT count(*)::int AS n FROM resource_items WHERE asset_id IS NULL')).rows[0].n;
      let after='';do{const page=await withTransaction(c=>applyResourceBackfill(c,ws,10,after));after=page.nextCursor??'';}while(after);
      assert.deepEqual(await fingerprint(),before);
      assert.equal((await query('SELECT count(*)::int AS n FROM resource_items WHERE asset_id IS NULL')).rows[0].n,placeholders);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger')).rows[0].n,0);
    });
    await t.test('active discovery is owned, scoped, bounded and independent from resource retention',async()=>{
      await task('running',peer);await task('running',owner,foreign);
      for(let i=0;i<65;i++)await task('running');
      const found=await api('GET','active-generations');assert.equal(found.items.length,64);assert.equal(found.hasMore,true);
      assert.equal((await api('GET','active-generations',undefined,peer)).items.length,1);
      await api('GET','generation/'+partial,undefined,peer,404);
      assert.equal((await api('GET','items?generationTaskId='+partial,undefined,peer)).total,0);
    });
    await t.test('retention expiry is not misreported as a new missing-output incident',async()=>{
      const id=await task('succeeded'),asset=await output(id);await archive(id);
      await query(`UPDATE resource_item_sources SET created_at=now()-interval '16 days' WHERE source_id=$1 AND source_type='generation'`,[id]);
      await query("UPDATE assets SET status='deleted',deleted_at=now() WHERE id=$1",[asset]);
      assert.equal((await api('GET','generation/'+id)).outputState,'expired');
      const issues=await api('GET','health/issues?kind=generation');
      assert.ok(!issues.items.some((row:any)=>row.id===id));
    });
  }finally{await app.close();await dispose();}
});
