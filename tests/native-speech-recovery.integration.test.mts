import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {withTaskAccess} from '../apps/server/src/infrastructure/task-access-context.ts';
import {HttpError} from '../apps/server/src/infrastructure/http.ts';
import {verifyNativeSpeech} from '../apps/server/src/infrastructure/native-transcript-verification.ts';
import {copyNativeSpeechRecovery} from '../apps/server/src/modules/native-speech-recovery.ts';

test('native speech recovery journals existing audio without regenerating or changing sensitive facts',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID();
  const config={baseUrl:'https://offline.invalid',apiKey:'fixture',configId:'fixture',transcriptionModel:'primary-asr',speechModel:'unused',voice:'unused'};
  const expected='这个商品非常好用售价199元',revision='a'.repeat(64);
  const transcript=(text=expected,probability=.99)=>({language:'zh',language_probability:.99,segments:[{start:0,end:3,text,avg_logprob:-.1,no_speech_prob:.01,compression_ratio:1,words:[{word:text,start:0,end:3,probability}]}]});
  let posts=0,gets=0,discoveries=0,mode='repair',candidate=expected,primaryProbability=.99,secondaryProbability=.99,handler:undefined|(()=>Promise<void>);
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    const url=String(input);
    if(url.endsWith('/models')){discoveries++;return Response.json({data:mode==='unavailable'?[]:[{id:'faster-whisper-small',owned_by:'local',capability:'transcription',fallback_for:'primary-asr',revision:mode==='changed-revision'&&discoveries>1?'c'.repeat(64):revision}]});}
    if(options?.method==='POST'){
      posts++;if(handler)await handler();
      if(mode==='lost')throw new TypeError('lost response');
      if(mode==='oversized')return new Response('x'.repeat(2*1024*1024+1));
      const secondary=String((options.body as FormData).get('model'))==='faster-whisper-small';
      if(mode==='lost-secondary'&&secondary)throw new TypeError('lost backup response');
      return Response.json(transcript(secondary?candidate:mode==='pass'?expected:expected.replace('好用','好勇'),secondary ? secondaryProbability : primaryProbability));
    }
    gets++;return mode==='running'?Response.json({status:'running'}):Response.json({status:'succeeded',result:transcript()});
  });
  const make=async()=>{
    const id=randomUUID(),asset=randomUUID(),token=randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters) VALUES($1,$2,'product-video','running',$3,$4,'{\"nativeSpeechRecoveryVersion\":1,\"audioMode\":\"model-native\",\"renderMode\":\"ai-original\"}'::jsonb)",[id,workspace,randomUUID(),token]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',128,'ready')",[asset,workspace,asset]);
    await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,asset_id) VALUES($1,$2,1,1,$3,$4)',[workspace,id,'fixture',asset]);return {id,asset,token};
  };
  const run=(task:Awaited<ReturnType<typeof make>>,overrides={})=>withGenerationExecution(task.token,()=>verifyNativeSpeech(config,Buffer.from('same audio'),4,{workspaceId:workspace,taskId:task.id,assetId:task.asset,expected,recoveryVersion:1,...overrides}));
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await t.test('one primary plus one local backup repairs a similar high confidence sentence and reuses after receipt removal',async()=>{
      const task=await make(),before=posts;mode='repair';candidate=expected;
      assert.equal((await run(task)).text,expected);assert.equal(posts-before,2);
      let receipt=(await query('SELECT metadata FROM assets WHERE id=$1',[task.asset]))!.rows[0].metadata.nativeTranscriptReceipt;
      assert.equal(receipt.recovery.accepted,true);assert.equal(receipt.verdict,'passed');
      await query("UPDATE assets SET metadata=metadata-'nativeTranscriptReceipt' WHERE id=$1",[task.asset]);
      assert.equal((await run(task)).text,expected);assert.equal(posts-before,2);
      await assert.rejects(()=>run(task,{expected:'changed script'}),{code:'NATIVE_SPEECH_BINDING_CHANGED'});
    });
    await t.test('digit and negation conflicts and low confidence never adopt the saved script',async()=>{
      for(const text of [expected.replace('199','19.9'),expected.replace('好用','不好用')]){
        const task=await make();candidate=text;mode='repair';
        assert.equal((await run(task)).text,expected.replace('好用','好勇'));
        const receipt=(await query('SELECT metadata FROM assets WHERE id=$1',[task.asset]))!.rows[0].metadata.nativeTranscriptReceipt;assert.equal(receipt.recovery.accepted,false);
      }
    });
    await t.test('unavailable backup is pinned and does not cause future requests',async()=>{
      const task=await make(),before=posts;mode='unavailable';await run(task);
      await query("UPDATE assets SET metadata=metadata-'nativeTranscriptReceipt' WHERE id=$1",[task.asset]);mode='repair';await run(task);assert.equal(posts-before,1);
    });
    await t.test('oversized interrupted primary response cannot start a backup or reupload audio',async()=>{
      const task=await make(),before=posts,beforeDiscovery=discoveries;mode='oversized';
      await assert.rejects(()=>run(task),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});
      assert.equal(posts-before,1);assert.equal(discoveries,beforeDiscovery);
      const receipt=(await query('SELECT status FROM native_speech_recovery_requests WHERE task_id=$1',[task.id]))!.rows;
      assert.deepEqual(receipt,[{status:'unknown-execution'}]);
      mode='pass';assert.equal((await run(task)).text,expected);assert.equal(posts-before,1);
    });
    await t.test('lost primary response is queried with the same key and never reposted or backed up',async()=>{
      const task=await make(),before=posts;mode='lost';await assert.rejects(()=>run(task),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});
      mode='running';await assert.rejects(()=>run(task),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});assert.equal(posts-before,1);
      mode='pass';assert.equal((await run(task)).text,expected);assert.equal(posts-before,1);assert.ok(gets>=2);
    });
    await t.test('low confidence backup cannot turn a mismatch into a pass',async()=>{
      const task=await make();candidate=expected;mode='repair';secondaryProbability=.6;
      try{assert.equal((await run(task)).text,expected.replace('好用','好勇'));}finally{secondaryProbability=.99;}
    });
    await t.test('lost backup response is retrieved without submitting either recognizer again',async()=>{
      const task=await make(),before=posts;mode='lost-secondary';candidate=expected;
      await assert.rejects(()=>run(task),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});assert.equal(posts-before,2);
      mode='pass';assert.equal((await run(task)).text,expected);assert.equal(posts-before,2);
    });
    await t.test('concurrent same-owner verification cannot double submit',async()=>{
      const task=await make(),before=posts;mode='pass';let entered!:()=>void,release!:()=>void;
      const pending=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
      handler=async()=>{entered();await gate;};const first=run(task);
      try{await pending;await assert.rejects(()=>run(task),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});}finally{handler=undefined;release();}
      assert.equal((await first).text,expected);assert.equal(posts-before,1);
    });
    await t.test('backup capability revision changes do not submit to the changed model or rerun primary',async()=>{
      const task=await make(),before=posts;mode='changed-revision';discoveries=0;candidate=expected;
      assert.equal((await run(task)).text,expected.replace('好用','好勇'));assert.equal(posts-before,1);
      await query("UPDATE assets SET metadata=metadata-'nativeTranscriptReceipt' WHERE id=$1",[task.asset]);mode='repair';await run(task);assert.equal(posts-before,1);
      const row=(await query("SELECT status,error_code FROM native_speech_recovery_requests WHERE task_id=$1 AND kind='secondary'",[task.id]))!.rows[0];assert.equal(row.status,'failed');assert.equal(row.error_code,'NATIVE_SPEECH_SECONDARY_CHANGED');
    });
    await t.test('eight backup positions remain spent for all shots in the task',async()=>{
      const task=await make();mode='repair';candidate=expected;const before=posts;
      for(let index=0;index<9;index++){
        const shot=index===0?task:await make();
        if(index>0)await query('UPDATE fission_original_shots SET task_id=$2,shot_index=$3 WHERE task_id=$1',[shot.id,task.id,index+1]);
        const result=await run({...task,asset:shot.asset});assert.equal(result.text,index<8?expected:expected.replace('好用','好勇'));
      }
      assert.equal(posts-before,17,'nine primary and at most eight backup uploads');
      const requests=(await query("SELECT count(*)::int AS n FROM native_speech_recovery_requests WHERE task_id=$1 AND kind='secondary'",[task.id]))!.rows[0].n;assert.equal(requests,8);
    });
    await t.test('replacement cannot save, while successor only queries the original request',async()=>{
      const task=await make(),replacement=randomUUID(),before=posts;mode='pass';handler=async()=>{await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,replacement]);};
      await assert.rejects(()=>run(task),{code:'GENERATION_EXECUTION_REPLACED'});handler=undefined;task.token=replacement;
      assert.equal((await run(task)).text,expected);assert.equal(posts-before,1);
    });
    await t.test('copied paid-shot retry inherits original unknown request and does not submit again',async()=>{
      const source=await make();mode='lost';const before=posts;await assert.rejects(()=>run(source),{code:'NATIVE_SPEECH_EXECUTION_UNKNOWN'});
      const target=await make();await query('UPDATE fission_original_shots SET asset_id=$2 WHERE task_id=$1',[target.id,source.asset]);target.asset=source.asset;
      await withTransaction(client=>copyNativeSpeechRecovery(client,workspace,source.id,target.id));mode='pass';assert.equal((await run(target)).text,expected);assert.equal(posts-before,1);
      const row=(await query('SELECT source_request_id FROM native_speech_recovery_requests WHERE task_id=$1',[target.id]))!.rows[0];assert.ok(row.source_request_id);
    });
    await t.test('workspace, revoked access and unrelated asset cannot submit',async()=>{
      const task=await make(),unrelated=await make(),before=posts;
      await assert.rejects(()=>run(task,{workspaceId:other}),{code:'GENERATION_EXECUTION_REPLACED'});
      await assert.rejects(()=>run(task,{assetId:unrelated.asset}),{code:'NATIVE_REVIEW_SHOT_NOT_FOUND'});
      await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},()=>run(task)),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});assert.equal(posts,before);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
    });
  }finally{handler=undefined;await dispose();}
});
