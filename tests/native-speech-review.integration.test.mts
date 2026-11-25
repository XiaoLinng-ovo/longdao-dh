import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {billingTestDatabase} from './billing-test-database.mts';
import {buildApp} from '../apps/server/src/app.ts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {getObjectStorage} from '../apps/server/src/infrastructure/storage.ts';
import {verifyNativeSpeech} from '../apps/server/src/infrastructure/native-transcript-verification.ts';

test('native speech review is scoped, versioned, audited and explicitly recoverable',{skip:!process.env.DATABASE_URL,timeout:60000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  try{
    const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),task=randomUUID(),asset=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Native review fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Native review fixture')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Reviewer')",[user,user+'@test.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[user,workspace]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1::uuid,$2,'product-video','failed',$1::uuid::text,$3::jsonb,$4)",[task,workspace,JSON.stringify({renderMode:'ai-original',audioMode:'model-native'}),user]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture','paid.mp4','video','video/mp4',128,'ready','{}'::jsonb)",[asset,workspace]);
    await query("INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id) VALUES($1,$2,1,1,'fixture','paid-job',$3)",[workspace,task,asset]);
    let calls=0;
    t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({language:'zh',segments:[{start:0,end:2,text:'识别偏差',avg_logprob:-0.1}]});});
    t.mock.method(getObjectStorage(),'createDownloadUrl',async()=>({url:'https://offline.invalid/paid.mp4',expiresAt:new Date().toISOString(),provider:'s3',bucket:'fixture',objectKey:'paid.mp4'}));
    const config={baseUrl:'https://speech.invalid',apiKey:'fixture',configId:'fixture',transcriptionModel:'fixture-asr',speechModel:'unused',voice:'unused'};
    const context={workspaceId:workspace,assetId:asset,expected:'保存口播'},audio=Buffer.from('unchanged-audio');
    const recognize=()=>verifyNativeSpeech(config,audio,4,context);
    await recognize();assert.equal(calls,1);
    const token=(await createSession(user,workspace)).token;
    const path='/api/v1/generation-tasks/'+task+'/native-speech-review';
    const call=async(method:'GET'|'POST',payload?:unknown,status=200,auth=token)=>{
      const response=await app.inject({method,url:path,headers:auth?{authorization:'Bearer '+auth}:{},...(payload?{payload}:{} )});
      assert.equal(response.statusCode,status,response.body);return response.json();
    };
    await t.test('another workspace cannot read or approve this task',async()=>{
      const other=randomUUID();
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Other workspace')",[other,org]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[user,other]);
      const otherToken=(await createSession(user,other)).token;
      await call('GET',undefined,404,otherToken);
      await call('POST',{assetId:asset,receiptKey:'0'.repeat(64),action:'recheck'},404,otherToken);
      const preview=await app.inject({method:'GET',url:'/api/v1/assets/'+asset+'/content',headers:{authorization:'Bearer '+otherToken}});
      assert.equal(preview.statusCode,404);
    });
    await t.test('original preview streams ranges through the authenticated public API',async()=>{
      const url='/api/v1/assets/'+asset+'/content';
      assert.equal((await app.inject({method:'GET',url})).statusCode,401);
      t.mock.method(getObjectStorage(),'openObject',async(_bucket:string,_key:string,range?:string)=>{
        assert.equal(range,'bytes=0-15');return {body:Readable.from(Buffer.alloc(16)),contentRange:'bytes 0-15/128',contentLength:16};
      });
      const response=await app.inject({method:'GET',url,headers:{authorization:'Bearer '+token,range:'bytes=0-15'}});
      assert.equal(response.statusCode,206);assert.equal(response.headers['content-range'],'bytes 0-15/128');assert.equal(response.rawPayload.length,16);
      const taskResponse=await app.inject({method:'GET',url:'/api/v1/generation-tasks/'+task,headers:{authorization:'Bearer '+token}});
      assert.equal(taskResponse.statusCode,200);assert.equal(taskResponse.json().data.nativeShotsAvailable,true);
    });
    let key='';
    await t.test('partial clips are visible without recognition approval and expose no private storage data',async()=>{
      const url='/api/v1/generation-tasks/'+task+'/clips';
      assert.equal((await app.inject({method:'GET',url})).statusCode,401);
      const response=await app.inject({method:'GET',url,headers:{authorization:'Bearer '+token}});
      assert.equal(response.statusCode,200);
      assert.deepEqual(response.json().data,{taskId:task,status:'failed',clips:[{assetId:asset,variant:1,shot:1,url:'/api/v1/assets/'+asset+'/content'}]});
      const other=randomUUID();
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Clip scope')",[other,org]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[user,other]);
      const otherToken=(await createSession(user,other)).token;
      assert.equal((await app.inject({method:'GET',url,headers:{authorization:'Bearer '+otherToken}})).statusCode,404);
      await query("UPDATE assets SET status='pending' WHERE id=$1",[asset]);
      assert.deepEqual((await app.inject({method:'GET',url,headers:{authorization:'Bearer '+token}})).json().data.clips,[]);
      await query("UPDATE assets SET status='ready',deleted_at=now() WHERE id=$1",[asset]);
      assert.deepEqual((await app.inject({method:'GET',url,headers:{authorization:'Bearer '+token}})).json().data.clips,[]);
      await query('UPDATE assets SET deleted_at=NULL WHERE id=$1',[asset]);
      assert.equal(calls,1,'reading clips must never call the provider');
    });
    await t.test('read exposes saved text, ASR difference and an authenticated same-origin original clip',async()=>{
      const data=(await call('GET')).data;const shot=data.shots[0];key=shot.receiptKey;
      assert.equal(shot.expected,context.expected);assert.equal(shot.actual,'识别偏差');assert.equal(shot.canApprove,true);
      assert.equal(shot.url,'/api/v1/assets/'+asset+'/content');assert.equal(shot.approval,null);
      assert.equal(calls,1,'review reads never invoke a model');
    });
    const approve=()=>({assetId:asset,receiptKey:key,action:'approve',listened:true,note:'已核听，实际口播与保存文案一致'});
    await t.test('unauthenticated and stale confirmations are rejected',async()=>{
      await call('GET',undefined,401,'');
      assert.equal((await call('POST',{...approve(),receiptKey:'0'.repeat(64)},409)).error.code,'NATIVE_REVIEW_STALE');
      assert.equal((await call('POST',{...approve(),listened:false},400)).error.code,'NATIVE_REVIEW_CONFIRMATION_REQUIRED');
      assert.equal((await call('POST',{...approve(),note:'  '},400)).error.code,'NATIVE_REVIEW_CONFIRMATION_REQUIRED');
    });
    await t.test('an unrelated shot cannot be approved',async()=>{
      assert.equal((await call('POST',{...approve(),assetId:randomUUID()},404)).error.code,'NATIVE_REVIEW_SHOT_NOT_FOUND');
    });
    await t.test('running task cannot be modified',async()=>{
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[task]);
      assert.equal((await call('POST',approve(),409)).error.code,'NATIVE_REVIEW_TASK_NOT_FAILED');
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task]);
    });
    await t.test('approval is idempotent, audited and does not itself queue paid work',async()=>{
      await call('POST',approve());await call('POST',approve());
      assert.equal((await query('SELECT count(*)::int n FROM native_speech_reviews'))!.rows[0].n,1);
      const result=await recognize();assert.ok(result.humanReview);assert.equal(result.humanReview?.reviewedBy,user);
      assert.equal(calls,1);assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[task]))!.rows[0].status,'failed');
      assert.equal((await query("SELECT count(*)::int n FROM audit_logs WHERE action='generation.native-speech.approve'"))!.rows[0].n,2);
    });
    await t.test('audio, script and configuration changes never inherit approval',async()=>{
      assert.equal((await verifyNativeSpeech(config,Buffer.from('changed-audio'),4,context)).humanReview,undefined);
      assert.equal((await verifyNativeSpeech(config,audio,4,{...context,expected:'修改的口播'})).humanReview,undefined);
      assert.equal((await verifyNativeSpeech({...config,transcriptionModel:'changed-model'},audio,4,context)).humanReview,undefined);
      assert.equal((await verifyNativeSpeech({...config,configId:'changed-source'},audio,4,context)).humanReview,undefined);
      await recognize();
      assert.equal((await recognize()).humanReview,undefined,'returning to an old key never resurrects revoked approval');
    });
    await t.test('recheck revokes prior confirmation but preserves paid checkpoints and history',async()=>{
      const before=calls;
      await call('POST',{assetId:asset,receiptKey:key,action:'recheck'});
      assert.equal(calls,before,'recheck only changes state; normal recovery executes recognition');
      assert.ok((await query('SELECT revoked_at FROM native_speech_reviews'))!.rows[0].revoked_at);
      assert.equal((await query('SELECT provider_job_id,asset_id FROM fission_original_shots WHERE task_id=$1',[task]))!.rows[0].provider_job_id,'paid-job');
      const result=await recognize();assert.equal(result.humanReview,undefined);assert.equal(calls,before+1);
      await call('POST',approve());
      assert.equal((await query('SELECT count(*)::int n FROM native_speech_reviews'))!.rows[0].n,2,'old revoked decision is retained');
    });
  }finally{await app.close();await dispose();}
});
