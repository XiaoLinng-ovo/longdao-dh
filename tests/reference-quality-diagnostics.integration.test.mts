import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';

test('quality diagnostics are admin-only, tenant scoped, read only and honest about partial costs',{skip:!process.env.DATABASE_URL,timeout:60000},async()=>{
  const dispose=await billingTestDatabase(),app=buildApp(),org=randomUUID(),workspace=randomUUID(),other=randomUUID();
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Diagnostics fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    const session=async(role:string,scope=workspace)=>{
      const id=randomUUID();await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,scope,role]);
      if(role==='platform_admin')await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
      return(await createSession(id,scope)).token;
    };
    const admin=await session('platform_admin'),reader=await session('brand_operator'),otherAdmin=await session('platform_admin',other);
    const task=async(scope=workspace,policy=true,age=0)=>{
      const id=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,created_at) VALUES($1,$2,'storyboard','failed',$3,$4::jsonb,$5,now()-make_interval(days=>$6))",[id,scope,randomUUID(),JSON.stringify(policy?{creativePolicyVersion:1}:{}),randomUUID(),age]);return id;
    };
    const a=await task(),b=await task(),foreign=await task(other),legacy=await task(workspace,false),expired=await task(workspace,true,40);
    const receipt=async(taskId:string,scope:string,status:string,cost:number|null,currency:string|null,source:string|null=null)=>{
      const id=randomUUID();await query("INSERT INTO generation_creative_requests(id,workspace_id,task_id,variant_index,stage,binding,request_hash,status,owner_token,cost_amount,cost_currency,source_request_id,result) VALUES($1,$2,$3,1,'script','private-binding',$4,$5,$6,$7,$8,$9,'{\"apiKey\":\"never-expose\",\"text\":\"private transcript\"}'::jsonb)",[id,scope,taskId,randomUUID().replaceAll('-','').repeat(2),status,randomUUID(),cost,currency,source]);return id;
    };
    const paid=await receipt(a,workspace,'succeeded',.03,'USD');await receipt(b,workspace,'succeeded',null,null,paid);
    const review=await task();await query("UPDATE generation_tasks SET task_type='frame-analysis',parameters='{\"analysisPipelineVersion\":3}'::jsonb WHERE id=$1",[review]);
    await query('INSERT INTO reference_review_runs(workspace_id,task_id,binding) VALUES($1,$2,$3)',[workspace,review,'a'.repeat(64)]);
    for(const stage of ['lookup','model'])await query("INSERT INTO reference_review_requests(workspace_id,task_id,phase,stage,input_binding,status,owner_token,cost_amount,cost_currency) VALUES($1,$2,'initial',$3,$4,$5,$6,$7,$8)",[workspace,review,stage,'b'.repeat(64),stage==='lookup'?'unknown-execution':'succeeded',randomUUID(),stage==='model'?.04:null,stage==='model'?'USD':null]);
    for(const slot of ['visual-0','narrative-global'])await query("INSERT INTO reference_model_requests(workspace_id,task_id,request_slot,binding,status,owner_token,cost_amount,cost_currency,result) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{\"private\":\"raw model text\"}'::jsonb)",[workspace,review,slot,'c'.repeat(64),slot==='visual-0'?'succeeded':'unknown-execution',randomUUID(),slot==='visual-0'?.05:null,slot==='visual-0'?'USD':null]);
    await receipt(a,workspace,'failed',.02,'CNY');await receipt(b,workspace,'unknown-execution',null,null);await receipt(a,workspace,'running',null,null);
    const nativeAsset=randomUUID(),nativeRequest=randomUUID();
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','native','video','video/mp4',128,'ready')",[nativeAsset,workspace]);
    for(const id of [a,b])await query('INSERT INTO native_speech_recovery_runs(workspace_id,task_id,asset_id,binding) VALUES($1,$2,$3,$4)',[workspace,id,nativeAsset,'a'.repeat(64)]);
    for(const id of [a,b])await query("INSERT INTO native_speech_recovery_requests(id,workspace_id,task_id,asset_id,kind,request_key,source_request_id,model,status,owner_token) VALUES($1,$2,$3,$4,'primary',$5,$6,'fixture','unknown-execution',$7)",[id===a?nativeRequest:randomUUID(),workspace,id,nativeAsset,'b'.repeat(64),id===b?nativeRequest:null,randomUUID()]);
    await receipt(foreign,other,'succeeded',999,'USD');await receipt(legacy,workspace,'succeeded',888,'USD');await receipt(expired,workspace,'succeeded',777,'USD');
    for(const [decision,age] of [['insufficient',2],['qualified',1]] as const)await query("INSERT INTO generation_quality_reports(workspace_id,task_id,stage,policy_version,subject_hash,decision,report,created_at) VALUES($1,$2,'creative',1,$3,$4,'{\"private\":true}'::jsonb,now()-make_interval(secs=>$5))",[workspace,a,randomUUID(),decision,age]);
    const path='/api/v1/fission-pipeline/analysis-policy/diagnostics';
    const read=(token:string,suffix='')=>app.inject({method:'GET',url:path+suffix,headers:{authorization:'Bearer '+token}});
    assert.equal((await read(reader)).statusCode,403);assert.equal((await read(admin,'?days=91')).statusCode,400);
    assert.equal((await read(admin,'?workspaceId='+other)).json().data.cohortTasks,3);
    const response=await read(admin);assert.equal(response.statusCode,200);const data=response.json().data;
    assert.equal(data.cohortTasks,3);assert.equal(data.tasksWithoutReports,2);assert.equal(data.days,30);
    assert.deepEqual(data.quality,[{stage:'creative',decision:'qualified',count:1}]);
    assert.deepEqual(data.recordedCosts,[{currency:'CNY',amount:'0.02',receipts:1},{currency:'USD',amount:'0.12',receipts:3}]);
    assert.equal(data.requestsWithoutCost,4);assert.equal(data.inheritedReceipts,1);assert.equal(data.completePipelineCost,false);
    assert.equal(data.costScope,'creative-output-and-reference-model-review-only');assert.equal(data.unresolved.find((row:{kind:string})=>row.kind==='reference-review').count,1);
    assert.equal(data.unresolved.find((row:{kind:string})=>row.kind==='reference-model').count,1);
    assert.equal(data.unresolved.find((row:{kind:string})=>row.kind==='creative').count,2);
    assert.equal(data.unresolved.find((row:{kind:string})=>row.kind==='native-speech').count,1,'copied native request does not double count unknown execution');
    assert.equal((await read(otherAdmin)).json().data.cohortTasks,1);
    assert.equal((await read(admin,'?days=90')).json().data.cohortTasks,4);
    assert.doesNotMatch(response.body,/private-binding|never-expose|private transcript|apiKey|private/);
    assert.equal((await query("SELECT status FROM generation_creative_requests WHERE task_id=$1 AND status='running'",[a]))!.rowCount,1);
    assert.equal((await query('SELECT count(*)::int AS n FROM reference_analysis_rollouts'))!.rows[0].n,0);
  } finally {await app.close();await dispose();}
});
