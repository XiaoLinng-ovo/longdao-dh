import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { collectReferenceSubtitles } from '../apps/server/src/modules/reference-subtitle-runtime.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
test('reference subtitle runtime reuses confirmed scans and queries uncertain calls without reupload',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),originalFetch=globalThis.fetch;
  let posts=0,queries=0,modelsAvailable=true,lost=false,bodyLost=false;
  let onModels:undefined|(()=>Promise<void>);
  const result={duration:60,model:'rapidocr-zh',segments:[{start:58,end:60,text:'片尾观察',confidence:.95}],coverage:{version:1,complete:true,processedSeconds:60,sampleInterval:.5,sampleCount:120,region:'lower-40-93-percent'}};
  globalThis.fetch=async(url,options)=>{
    const path=String(url);
    if(path.endsWith('/models')){await onModels?.();return Response.json({data:modelsAvailable?[{id:'rapidocr-zh',capability:'subtitle-ocr'}]:[]});}
    if(options?.method==='POST'){posts++;assert.match(String((options.headers as Record<string,string>)['X-Idempotency-Key']),/^[a-f0-9]{64}$/);if(lost)throw new Error('lost reply');if(bodyLost)return new Response(new ReadableStream({pull(controller){controller.error(new Error('body lost'));}}));return Response.json(result);}
    queries++;return Response.json({status:'succeeded',result});
  };
  const makeTask=async()=>{const taskId=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token) VALUES($1,$2,'frame-analysis','running',$3,'{\"analysisPipelineVersion\":3,\"referenceSubtitleVersion\":1}'::jsonb,$4)",[taskId,workspace,randomUUID(),token]);return {taskId,token,workspaceId:workspace,videoId:randomUUID(),assetId:randomUUID(),bytes:Buffer.from('local-video-fixture'),duration:60,config:{baseUrl:'http://speech.invalid',apiKey:'fixture-only',configId:'fixture',transcriptionModel:'fixture',speechModel:'fixture',voice:'fixture'}};};
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    await t.test('confirmed receipt reused; changed source refuses cache',async()=>{
      const input=await makeTask(),before=posts;const first=await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input));
      assert.equal(first.status,'available');assert.deepEqual(await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input)),first);assert.equal(posts,before+1);
      await assert.rejects(()=>withGenerationExecution(input.token,()=>collectReferenceSubtitles({...input,bytes:Buffer.from('different')})),(e:unknown)=>e instanceof HttpError&&e.code==='ANALYSIS_BINDING_CHANGED');
    });
    await t.test('missing optional OCR is explicit, persisted and never repeatedly posted',async()=>{
      const input=await makeTask(),before=posts;modelsAvailable=false;const first=await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input));assert.equal(first.status,'unavailable');
      modelsAvailable=true;assert.equal((await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input))).status,'unavailable');assert.equal(posts,before);
    });
    await t.test('lost response survives owner change and reconciles only existing request',async()=>{
      const input=await makeTask(),before=posts;lost=true;await assert.rejects(()=>withGenerationExecution(input.token,()=>collectReferenceSubtitles(input)),(e:unknown)=>e instanceof HttpError&&e.code==='ANALYSIS_EXECUTION_UNKNOWN');
      input.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[input.taskId,input.token]);lost=false;
      assert.equal((await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input))).status,'available');assert.equal(posts,before+1);assert.equal(queries,1);
      const saved=(await query("SELECT attempts,status FROM reference_analysis_chunks WHERE kind='ocr' AND run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1)",[input.taskId]))!.rows[0];assert.equal(saved.attempts,1);assert.equal(saved.status,'succeeded');
    });
    await t.test('response body loss remains queryable unknown, not a malformed confirmed receipt',async()=>{
      const input=await makeTask(),before=posts,beforeQueries=queries;bodyLost=true;
      try{await assert.rejects(()=>withGenerationExecution(input.token,()=>collectReferenceSubtitles(input)),{code:'ANALYSIS_EXECUTION_UNKNOWN'});}finally{bodyLost=false;}
      assert.equal((await query("SELECT status FROM reference_analysis_chunks WHERE kind='ocr' AND run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1)",[input.taskId]))!.rows[0].status,'unknown-execution');
      assert.equal((await withGenerationExecution(input.token,()=>collectReferenceSubtitles(input))).status,'available');assert.equal(posts,before+1);assert.equal(queries,beforeQueries+1);
    });
    await t.test('lease expiration during capability discovery prevents the video upload',async()=>{
      const input=await makeTask(),before=posts;
      onModels=async()=>{await query("UPDATE reference_analysis_runs SET lease_until=now()-interval '1 second' WHERE task_id=$1",[input.taskId]);};
      try{await assert.rejects(()=>withGenerationExecution(input.token,()=>collectReferenceSubtitles(input)),{code:'ANALYSIS_LEASE_LOST'});}finally{onModels=undefined;}
      assert.equal(posts,before);
    });
  } finally {globalThis.fetch=originalFetch;await dispose();}
});
