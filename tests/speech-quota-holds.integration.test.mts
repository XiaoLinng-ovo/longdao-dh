import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {acquireSpeechSlot} from '../apps/server/src/infrastructure/speech-tenancy.ts';
import {transcribeSpeech,readTranscriptionResult,extractBurnedSubtitles,readSubtitleResult} from '../apps/server/src/infrastructure/ai-providers/speech.ts';

test('internal speech quota holds survive uncertainty, lease expiry and scoped reconciliation',{
  skip:!process.env.DATABASE_URL,timeout:60000,
},async t=>{
  const dispose=await billingTestDatabase();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('External HTTP forbidden');});
  const scope=async(limit=100)=>{
    const org=randomUUID(),workspace=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Quota fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Quota fixture')",[workspace,org]);
    await query('INSERT INTO enterprise_speech_policies(organization_id,asr_seconds,ocr_seconds,tts_characters) VALUES($1,$2,$2,$2)',[org,limit]);
    return {org,workspace,config:{workspaceId:workspace,baseUrl:'https://speech.fixture.invalid',apiKey:'fixture',configId:'fixture',transcriptionModel:'fixture',speechModel:'fixture',voice:'fixture'}};
  };
  const state=async(workspace:string,key:string)=>(await query<any>('SELECT status,finished_at FROM enterprise_speech_jobs WHERE workspace_id=$1 AND request_key=$2',[workspace,key]))!.rows;
  try{
    await t.test('unknown work keeps quota after twenty minutes and concurrent reservations cannot overdraw it',async()=>{
      const s=await scope(10),key='a'.repeat(64);
      const finish=await acquireSpeechSlot(s.workspace,'asr',8,undefined,1000,key);await finish(false,true);await finish(false);
      await query("UPDATE enterprise_speech_jobs SET lease_until=now()-interval '1 day' WHERE workspace_id=$1",[s.workspace]);
      const claims=await Promise.allSettled([acquireSpeechSlot(s.workspace,'asr',2,undefined,1000),acquireSpeechSlot(s.workspace,'asr',2,undefined,1000)]);
      assert.equal(claims.filter(item=>item.status==='fulfilled').length,1);
      assert.equal(claims.filter(item=>item.status==='rejected'&&item.reason.code==='SPEECH_QUOTA_EXCEEDED').length,1);
      for(const claim of claims)if(claim.status==='fulfilled')await claim.value(false);
      await assert.rejects(()=>acquireSpeechSlot(s.workspace,'asr',3,undefined,1000),{code:'SPEECH_QUOTA_EXCEEDED'});
      assert.deepEqual(await state(s.workspace,key),[{status:'unknown-execution',finished_at:null}]);
      const other=await scope(10),release=await acquireSpeechSlot(other.workspace,'asr',10,undefined,1000);await release(true);
      assert.deepEqual(await state(s.workspace,key),[{status:'unknown-execution',finished_at:null}]);
    });
    await t.test('legacy cleanup and reservation SQL cannot release or spend held quota',async()=>{
      const s=await scope(10),key='3'.repeat(64);
      const finish=await acquireSpeechSlot(s.workspace,'asr',8,undefined,1000,key);
      await query("UPDATE enterprise_speech_jobs SET lease_until=now()-interval '1 day' WHERE workspace_id=$1",[s.workspace]);
      await query("UPDATE enterprise_speech_jobs SET status='failed',finished_at=now() WHERE workspace_id=$1 AND status IN ('queued','running') AND lease_until<now()",[s.workspace]);
      assert.deepEqual(await state(s.workspace,key),[{status:'unknown-execution',finished_at:null}]);
      const legacy=(await query<any>("SELECT coalesce(sum(units),0)::int AS used FROM enterprise_speech_jobs WHERE organization_id=$1 AND status IN ('queued','running','succeeded')",[s.org]))!.rows[0];
      assert.equal(legacy.used,0);
      await assert.rejects(()=>query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units) VALUES($1,$2,'asr',3)",[s.org,s.workspace]),/SPEECH_QUOTA_EXCEEDED/);
      assert.equal((await query('SELECT 1 FROM enterprise_speech_jobs WHERE workspace_id=$1',[s.workspace]))!.rowCount,1);
      await finish(false);assert.equal((await state(s.workspace,key))[0].status,'unknown-execution');
    });
    await t.test('unresolved requests also bound legacy queue admission even when numeric quota remains',async()=>{
      const s=await scope(100);
      await query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,status) SELECT $1,$2,'asr',1,'unknown-execution' FROM generate_series(1,20)",[s.org,s.workspace]);
      await assert.rejects(()=>query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units) VALUES($1,$2,'asr',1)",[s.org,s.workspace]),/SPEECH_QUEUE_FULL/);
      assert.equal((await query('SELECT 1 FROM enterprise_speech_jobs WHERE workspace_id=$1',[s.workspace]))!.rowCount,20);
    });
    await t.test('expired queued work is released but expired running work becomes an unresolved hold',async()=>{
      const s=await scope(10);
      for(const [status,key,units]of[['queued','b',3],['running','c',4]] as const)
        await query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,status,request_key,lease_until) VALUES($1,$2,'asr',$3,$4,$5,now()-interval '1 day')",[s.org,s.workspace,units,status,key.repeat(64)]);
      const finish=await acquireSpeechSlot(s.workspace,'asr',6,undefined,1000);await finish(true);
      assert.equal((await state(s.workspace,'b'.repeat(64)))[0].status,'failed');
      assert.deepEqual(await state(s.workspace,'c'.repeat(64)),[{status:'unknown-execution',finished_at:null}]);
      await assert.rejects(()=>acquireSpeechSlot(s.workspace,'asr',1,undefined,1000),{code:'SPEECH_QUOTA_EXCEEDED'});
    });
    await t.test('a keyed ASR transport failure submits once and only a valid scoped result settles its hold',async st=>{
      const s=await scope(4),other=await scope(4),key='d'.repeat(64);let posts=0,mode='lost';
      st.mock.method(globalThis,'fetch',async(_url,init)=>{
        if(init?.method==='POST'){posts++;throw new TypeError('lost response');}
        if(mode==='missing')return new Response(null,{status:404});
        if(mode==='running')return Response.json({status:'running'});
        if(mode==='malformed')return Response.json({status:'succeeded',result:{}});
        if(mode==='failed')return Response.json({status:'failed'});
        return Response.json({status:'succeeded',result:{segments:[{start:0,end:1,text:'原音'}]}});
      });
      await assert.rejects(()=>transcribeSpeech(s.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:3,requestKey:key}),{code:'SPEECH_CONNECTION_FAILED'});
      assert.equal(posts,1);assert.equal((await state(s.workspace,key))[0].status,'unknown-execution');
      const foreign=await acquireSpeechSlot(other.workspace,'asr',2,undefined,1000,key);await foreign(false,true);
      const ocr=await acquireSpeechSlot(s.workspace,'ocr',2,undefined,1000,key);await ocr(false,true);
      for(const next of['missing','running','malformed']){
        mode=next;try{await readTranscriptionResult(s.config,key,2);}catch(error){assert.equal(next,'malformed');}
        assert.equal((await state(s.workspace,key)).find(row=>row.status==='unknown-execution')?.status,'unknown-execution');
      }
      mode='succeeded';assert.equal((await readTranscriptionResult(s.config,key,2)).status,'succeeded');
      const own=(await query<any>('SELECT operation,status FROM enterprise_speech_jobs WHERE workspace_id=$1 AND request_key=$2 ORDER BY operation',[s.workspace,key]))!.rows;
      assert.deepEqual(own,[{operation:'asr',status:'succeeded'},{operation:'ocr',status:'unknown-execution'}]);
      assert.equal((await state(other.workspace,key))[0].status,'unknown-execution');
      assert.equal(posts,1);
      await acquireSpeechSlot(s.workspace,'asr',2,undefined,1000,'e'.repeat(64));
      await query("UPDATE enterprise_speech_jobs SET lease_until=now()-interval '1 day' WHERE workspace_id=$1 AND request_key=$2",[s.workspace,'e'.repeat(64)]);
      mode='failed';assert.equal((await readTranscriptionResult(s.config,'e'.repeat(64),2)).status,'failed');
      assert.equal((await state(s.workspace,'e'.repeat(64)))[0].status,'failed');
      const after=await acquireSpeechSlot(s.workspace,'asr',2,undefined,1000);await after(false);
    });
    await t.test('ambiguous HTTP errors retain quota while explicit authentication rejection releases unsubmitted usage',async st=>{
      const s=await scope(4),key='1'.repeat(64),authKey='2'.repeat(64);let posts=0,mode='server';
      st.mock.method(globalThis,'fetch',async(_url,init)=>{
        if(init?.method==='POST'){posts++;return new Response('',{status:mode==='auth'?401:503});}
        return Response.json({status:'failed'});
      });
      await assert.rejects(()=>transcribeSpeech(s.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:3,requestKey:key}),{code:'SPEECH_API_UNAVAILABLE'});
      assert.equal(posts,1);assert.equal((await state(s.workspace,key))[0].status,'unknown-execution');
      await assert.rejects(()=>acquireSpeechSlot(s.workspace,'asr',3,undefined,1000),error=>error.code==='SPEECH_QUOTA_EXCEEDED'&&/待确认/.test(error.message));
      mode='auth';await assert.rejects(()=>transcribeSpeech(s.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:3,requestKey:authKey}),{code:'SPEECH_API_UNAVAILABLE'});
      assert.equal(posts,2);assert.equal((await state(s.workspace,authKey))[0].status,'failed');
      assert.equal((await state(s.workspace,key))[0].status,'unknown-execution');
      assert.equal((await readTranscriptionResult(s.config,key,2)).status,'failed');
      const release=await acquireSpeechSlot(s.workspace,'asr',4,undefined,1000);await release(false);
    });
    await t.test('completed malformed ASR consumes usage while an oversized interrupted result stays unresolved',async st=>{
      let mode='malformed';
      st.mock.method(globalThis,'fetch',async()=>mode==='malformed'?Response.json({}):new Response('x'.repeat(2*1024*1024+1)));
      const complete=await scope(2),key='4'.repeat(64);
      await assert.rejects(()=>transcribeSpeech(complete.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:1,requestKey:key}),{code:'SPEECH_RESPONSE_INVALID'});
      assert.equal((await state(complete.workspace,key))[0].status,'succeeded','usage completion is independent of transcript quality');
      await assert.rejects(()=>acquireSpeechSlot(complete.workspace,'asr',1,undefined,1000),{code:'SPEECH_QUOTA_EXCEEDED'});
      mode='oversized';const interrupted=await scope(2);
      await assert.rejects(()=>transcribeSpeech(interrupted.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:1,requestKey:key}),{code:'SPEECH_RESPONSE_INVALID',executionUnknown:true});
      assert.equal((await state(interrupted.workspace,key))[0].status,'unknown-execution');
      await assert.rejects(()=>acquireSpeechSlot(interrupted.workspace,'asr',1,undefined,1000),{code:'SPEECH_QUOTA_EXCEEDED'});
    });
    await t.test('OCR stream loss retains its request key and a real terminal lookup resolves only OCR',async st=>{
      const s=await scope(4),key='f'.repeat(64);let posts=0,mode='running';
      st.mock.method(globalThis,'fetch',async(_url,init)=>{
        if(init?.method==='POST'){posts++;return new Response(new ReadableStream({start(controller){controller.error(new TypeError('stream lost'));}}));}
        if(mode==='running')return Response.json({status:'running'});
        return Response.json({status:'succeeded',result:{duration:2,model:'rapidocr-zh',segments:[],coverage:{version:1,complete:true,processedSeconds:2,sampleInterval:.5,sampleCount:4,region:'lower-40-93-percent'}}});
      });
      await assert.rejects(()=>extractBurnedSubtitles(s.config,Buffer.from('fixture'),.5,2,{strict:true,requireCoverage:true,requestKey:key}),{code:'SPEECH_CONNECTION_FAILED'});
      assert.deepEqual(await state(s.workspace,key),[{status:'unknown-execution',finished_at:null}]);
      assert.equal((await readSubtitleResult(s.config,key,2)).status,'running');
      assert.equal((await state(s.workspace,key))[0].status,'unknown-execution');
      mode='succeeded';assert.equal((await readSubtitleResult(s.config,key,2)).status,'succeeded');
      assert.equal((await state(s.workspace,key))[0].status,'succeeded');assert.equal(posts,1);
    });
    await t.test('revocation before upload releases an unsubmitted reservation without making any HTTP request',async st=>{
      const s=await scope(2);let calls=0;st.mock.method(globalThis,'fetch',async()=>{calls++;throw new Error('must not submit');});
      await assert.rejects(()=>transcribeSpeech(s.config,Buffer.from('fixture'),2,1000,{queueTimeoutMs:1000,maxAttempts:1,requestKey:'0'.repeat(64),beforeSubmit:async()=>{throw Object.assign(new Error('revoked'),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});}}),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      assert.equal(calls,0);assert.equal((await state(s.workspace,'0'.repeat(64)))[0].status,'failed');
      const finish=await acquireSpeechSlot(s.workspace,'asr',2,undefined,1000);await finish(false);
    });
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{await dispose();}
});
