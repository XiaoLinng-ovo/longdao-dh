import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {speechConfig} from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import {verifyNativeSpeech} from '../apps/server/src/infrastructure/native-transcript-verification.ts';
import {assessReadiness} from '../apps/server/src/infrastructure/application-readiness.ts';
import {buildApp} from '../apps/server/src/app.ts';

test('readiness is bounded and reports failures without leaking details',async()=>{
  const report=await assessReadiness({schema:async()=>['APPLICATION_SCHEMA_MISSING'],redis:async()=>{throw Error('private-secret');},workers:()=>new Promise(()=>{})},20);
  assert.equal(report.ready,false);assert.deepEqual(report.blockers,['APPLICATION_SCHEMA_MISSING','REDIS_UNAVAILABLE','WORKERS_UNAVAILABLE']);assert.ok(!JSON.stringify(report).includes('private-secret'));
});
test('optional speech health is advisory while workers remain required',async()=>{
  const degraded=await assessReadiness({workers:async()=>[],speech:async()=>['SPEECH_GATEWAY_NOT_READY']},100,['speech']);
  assert.equal(degraded.ready,true);assert.deepEqual(degraded.blockers,[]);assert.deepEqual(degraded.warnings,['SPEECH_GATEWAY_NOT_READY']);
  assert.equal(degraded.checks.find(check=>check.name==='speech')?.required,false);
  const stopped=await assessReadiness({workers:async()=>['GENERATION_WORKER_DISABLED'],speech:async()=>[]},100,['speech']);
  assert.equal(stopped.ready,false);assert.deepEqual(stopped.blockers,['GENERATION_WORKER_DISABLED']);
});
test('real speech configuration identity and deployed readiness contract',{skip:!process.env.DATABASE_URL},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const oldWorkers=process.env.ENABLE_WORKERS,oldRedis=process.env.REDIS_URL;
  try{
    const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),source=randomUUID(),second=randomUUID(),asset=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Readiness fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Readiness fixture')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[user,user+'@test.invalid']);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','clip.mp4','video','video/mp4',1,'ready')",[asset,workspace]);
    for(const id of [source,second])await query("INSERT INTO ai_model_configs(id,workspace_id,name,base_url,model,api_key) VALUES($1,$2,$1::uuid::text,'http://127.0.0.1:8001/v1','fixture-asr','secret')",[id,workspace]);
    await query('DELETE FROM platform_ai_capabilities');
    await query("INSERT INTO platform_ai_capabilities(capability,source_config_id,enabled,updated_by) VALUES('transcription',$1,true,$2)",[source,user]);
    let calls=0;t.mock.method(globalThis,'fetch',async(input,options)=>{
      const url=String(input);
      if(url.endsWith('/ready'))return Response.json({ready:true,transcription:true,ocr:true,transcription_model:'fixture-asr',recognition_policy:'blind-beam8-word-evidence-v1'});
      if(url.endsWith('/models'))return Response.json({data:[{id:'fixture-asr'},{id:'rapidocr-zh'}]});
      assert.ok(url.endsWith('/transcriptions'));assert.equal(options?.method,'POST');calls++;return Response.json({language:'zh',segments:[{start:0,end:1,text:'保存口播'}]});
    });
    const first=await speechConfig(workspace);assert.equal(first.configId,source);assert.equal(first.sourceRevision,1);assert.ok(first.bindingUpdatedAt);
    const recognize=async()=>verifyNativeSpeech(await speechConfig(workspace),Buffer.from('same'),2,{workspaceId:workspace,assetId:asset,expected:'保存口播'});
    await recognize();await recognize();assert.equal(calls,1);
    await query('UPDATE ai_model_configs SET config_revision=config_revision+1 WHERE id=$1',[source]);
    await recognize();assert.equal(calls,2,'real loader propagates source revision even with unchanged endpoint/model/key');
    await query("UPDATE platform_ai_capabilities SET source_config_id=$1 WHERE capability='transcription'",[second]);
    await recognize();assert.equal(calls,3,'real loader propagates a different source with identical connection settings');
    await query("UPDATE platform_ai_capabilities SET updated_at=updated_at+interval '1 second' WHERE capability='transcription'");
    await recognize();assert.equal(calls,4,'binding-only changes invalidate evidence');
    process.env.ENABLE_WORKERS='false';delete process.env.REDIS_URL;
    const healthy=await app.inject({url:'/api/health'});assert.equal(healthy.statusCode,200);assert.equal(healthy.json().data.schemaReady,true);
    const unavailable=await app.inject({url:'/api/ready'});assert.equal(unavailable.statusCode,503);
    assert.ok(unavailable.json().data.blockers.includes('GENERATION_WORKER_DISABLED'));assert.ok(unavailable.json().data.blockers.includes('REDIS_NOT_CONFIGURED'));
    assert.equal(calls,4,'readiness never executes inference');
    await query('DROP TABLE native_speech_reviews');
    assert.equal((await app.inject({url:'/api/health'})).statusCode,503,'a missing required migration never reports healthy');
  }finally{if(oldWorkers===undefined)delete process.env.ENABLE_WORKERS;else process.env.ENABLE_WORKERS=oldWorkers;if(oldRedis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=oldRedis;await app.close();await dispose();}
});
