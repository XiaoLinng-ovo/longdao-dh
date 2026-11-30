import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {withTaskAccess} from '../apps/server/src/infrastructure/task-access-context.ts';
import {referenceSpeechRequestKey} from '../apps/server/src/infrastructure/reference-speech-request-key.ts';
import {beginReferenceRun,claimReferenceChunk} from '../apps/server/src/modules/reference-analysis-runtime.ts';
import {readTranscriptionResult,readSubtitleResult} from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import {acquireSpeechSlot} from '../apps/server/src/infrastructure/speech-tenancy.ts';

test('shared speech result lookup proves tenant and live task ownership before exposing text',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase();
  let gets=0,cancelled=0;
  const denied={code:'SPEECH_RESULT_SCOPE_FORBIDDEN'};
  const config={baseUrl:'https://speech.fixture.invalid',apiKey:'fixture',configId:'fixture',transcriptionModel:'fixture',speechModel:'fixture',voice:'fixture'};
  const transcript={text:'原音证据',segments:[{start:0,end:2,text:'原音证据'}]};
  const result=()=>Response.json({status:'succeeded',result:transcript});
  t.mock.method(globalThis,'fetch',async(_url,init)=>{assert.notEqual(init?.method,'POST');gets++;return result();});
  const workspace=async(org=randomUUID())=>{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Scope fixture') ON CONFLICT DO NOTHING",[org]);
    await query('INSERT INTO enterprise_speech_policies(organization_id,asr_seconds,ocr_seconds,tts_characters) VALUES($1,100,100,100) ON CONFLICT DO NOTHING',[org]);
    const id=randomUUID();await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Scope fixture')",[id,org]);
    return {id,org};
  };
  const fixture=async(kind:'audio'|'ocr'='audio',w?:Awaited<ReturnType<typeof workspace>>)=>{
    w??=await workspace();
    const taskId=randomUUID(),token=randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token) VALUES($1,$2,'frame-analysis','running',$3,'{}',$4)",[taskId,w.id,randomUUID(),token]);
    const run=await withGenerationExecution(token,()=>beginReferenceRun(taskId,w.id,'scope-fixture',2));
    const chunk=await withGenerationExecution(token,()=>claimReferenceChunk(run,{key:'scope-fixture',start:0,end:2,inputStart:0,inputEnd:2},kind,true));
    const key=referenceSpeechRequestKey({workspaceId:w.id,runId:run.id,chunkId:chunk.id,kind,attempts:chunk.attempts});
    const scope={workspaceId:w.id,taskId};
    return {w,taskId,token,run,chunk,key,scope,read:()=>withGenerationExecution(token,()=>kind==='ocr'?readSubtitleResult(config,key,2,scope):readTranscriptionResult(config,key,2,scope))};
  };
  const noRequest=async(action:()=>Promise<unknown>)=>{const before=gets;await assert.rejects(action,denied);assert.equal(gets,before);};
  try{
    await t.test('scope-less, foreign workspace, sibling workspace, wrong operation and queued-only evidence are refused before GET',async()=>{
      const w=await workspace(),sibling=await workspace(w.org),foreign=await workspace(),key='a'.repeat(64);
      await query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,status,request_key) VALUES($1,$2,'asr',2,'unknown-execution',$3)",[w.org,w.id,key]);
      await noRequest(()=>readTranscriptionResult(config,key,2));
      for(const other of [sibling,foreign])await noRequest(()=>readTranscriptionResult({...config,workspaceId:other.id},key,2));
      await noRequest(()=>readSubtitleResult({...config,workspaceId:w.id},key,2));
      const queuedKey='b'.repeat(64);
      await query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,request_key) VALUES($1,$2,'asr',2,$3)",[w.org,w.id,queuedKey]);
      await noRequest(()=>readTranscriptionResult({...config,workspaceId:w.id},queuedKey,2));
      await query("UPDATE enterprise_speech_jobs SET status='failed',finished_at=now() WHERE workspace_id=$1 AND request_key=$2",[w.id,queuedKey]);
      assert.equal((await readTranscriptionResult({...config,workspaceId:w.id},key,2)).status,'succeeded');
    });
    await t.test('legacy ASR without quota rows recovers only under the original live task and key',async()=>{
      const f=await fixture(),other=await fixture('audio',f.w);
      await noRequest(()=>readTranscriptionResult(config,f.key,2,f.scope));
      await noRequest(()=>withGenerationExecution(other.token,()=>readTranscriptionResult(config,f.key,2,other.scope)));
      await noRequest(()=>withGenerationExecution(f.token,()=>readTranscriptionResult({...config,workspaceId:randomUUID()},f.key,2,f.scope)));
      await noRequest(()=>withGenerationExecution(f.token,()=>readSubtitleResult(config,f.key,2,f.scope)));
      assert.equal((await f.read()).status,'succeeded');
      assert.equal((await query('SELECT 1 FROM enterprise_speech_jobs WHERE workspace_id=$1',[f.w.id]))!.rowCount,0);
      await query('UPDATE reference_analysis_chunks SET attempts=0 WHERE id=$1',[f.chunk.id]);await noRequest(f.read);
      await query("UPDATE reference_analysis_chunks SET attempts=1,status='pending' WHERE id=$1",[f.chunk.id]);await noRequest(f.read);
    });
    await t.test('legacy OCR with no quota row uses its original chunk key, not a backfilled authorization',async st=>{
      const f=await fixture('ocr');
      st.mock.method(globalThis,'fetch',async(_url,init)=>{assert.notEqual(init?.method,'POST');gets++;return Response.json({status:'succeeded',result:{duration:2,model:'rapidocr-zh',segments:[],coverage:{version:1,complete:true,processedSeconds:2,sampleInterval:.5,sampleCount:4,region:'lower-40-93-percent'}}});});
      assert.equal((await f.read()).status,'succeeded');
      assert.equal((await query('SELECT 1 FROM enterprise_speech_jobs WHERE workspace_id=$1',[f.w.id]))!.rowCount,0);
    });
    await t.test('expired run or replaced worker cannot read the previous request',async()=>{
      const f=await fixture();
      await query("UPDATE reference_analysis_runs SET lease_until=now()-interval '1 second' WHERE id=$1",[f.run.id]);await noRequest(f.read);
      await query("UPDATE reference_analysis_runs SET lease_until=now()+interval '1 minute' WHERE id=$1",[f.run.id]);
      await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[f.taskId,randomUUID()]);await noRequest(f.read);
    });
    await t.test('task cancellation during response headers cancels the unread body and leaves quota held',async st=>{
      const f=await fixture(),release=await acquireSpeechSlot(f.w.id,'asr',2,undefined,1000,f.key);await release(false,true);
      st.mock.method(globalThis,'fetch',async()=>{
        gets++;await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[f.taskId]);
        return new Response(new ReadableStream({cancel(){cancelled++;}}));
      });
      const before=cancelled;await assert.rejects(f.read,denied);assert.equal(cancelled,before+1);
      assert.equal((await query('SELECT status FROM enterprise_speech_jobs WHERE workspace_id=$1',[f.w.id]))!.rows[0].status,'unknown-execution');
    });
    await t.test('worker replacement during body read never returns transcript or settles the hold',async st=>{
      const f=await fixture(),release=await acquireSpeechSlot(f.w.id,'asr',2,undefined,1000,f.key);await release(false,true);
      st.mock.method(globalThis,'fetch',async()=>{
        gets++;return new Response(new ReadableStream({async pull(controller){await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[f.taskId,randomUUID()]);controller.enqueue(new TextEncoder().encode(JSON.stringify({status:'succeeded',result:transcript})));controller.close();}},{highWaterMark:0}));
      });
      await assert.rejects(f.read,denied);
      assert.equal((await query('SELECT status FROM enterprise_speech_jobs WHERE workspace_id=$1',[f.w.id]))!.rows[0].status,'unknown-execution');
    });
    await t.test('actor revocation during fetch is preserved and closes the response stream',async st=>{
      const f=await fixture();let revoked=false;
      st.mock.method(globalThis,'fetch',async()=>{gets++;revoked=true;return new Response(new ReadableStream({cancel(){cancelled++;}}));});
      const before=cancelled;
      await assert.rejects(()=>withTaskAccess(async()=>{if(revoked)throw Object.assign(new Error('revoked'),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});},f.read),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      assert.equal(cancelled,before+1);
    });
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{await dispose();}
});
