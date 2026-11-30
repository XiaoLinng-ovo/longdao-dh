import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {withTaskAccess} from '../apps/server/src/infrastructure/task-access-context.ts';
import {HttpError} from '../apps/server/src/infrastructure/http.ts';
import {beginReferenceRun} from '../apps/server/src/modules/reference-analysis-runtime.ts';
import {executeReferenceModel} from '../apps/server/src/modules/reference-model-journal.ts';
import {collectWindowedUnderstanding} from '../apps/server/src/modules/reference-visual-runtime.ts';
import {collectReferenceNarrative} from '../apps/server/src/modules/reference-narrative-runtime.ts';
import {planReferenceVisuals} from '../apps/server/src/infrastructure/reference-visual-policy.ts';
import {summarizeReferenceMotion,planMotionReferenceVisuals} from '../apps/server/src/infrastructure/reference-motion-survey.ts';
import {createHash} from 'node:crypto';
import {normalizeReferenceGuidance} from '../apps/server/src/infrastructure/reference-guidance.ts';
import sharp from 'sharp';
import { observeChatUsage } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';

test('reference model receipts persist raw returned output and never repeat a paid interpretation',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID(),binding='a'.repeat(64);
  const make=async(duration=30)=>{const id=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters) VALUES($1,$2,'frame-analysis','running',$3,$4,'{\"analysisPipelineVersion\":3,\"referenceModelJournalVersion\":1}'::jsonb)",[id,workspace,randomUUID(),token]);await withGenerationExecution(token,()=>beginReferenceRun(id,workspace,'source-'+id,duration));return {id,token};};
  const result=()=>({status:'succeeded' as const,providerRequestId:'request-fixture',costAmountNumber:.04,costCurrency:'USD',outputReferences:{structured:{invalid:'raw model output'}},metadata:{usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')}});
  const scope=(task:{id:string},slot='visual-0')=>({workspaceId:workspace,taskId:task.id,slot,binding});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await t.test('raw response and cost survive semantic failure, missing costs remain unknown',async()=>{
      const task=await make();let calls=0;
      for(let replay=0;replay<2;replay++)assert.deepEqual(await withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),async()=>{calls++;return result();})),result());
      const row=(await query('SELECT status,result,cost_amount,cost_currency,provider_request_id FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0];assert.equal(calls,1);assert.equal(row.status,'succeeded');assert.equal(row.cost_amount,'0.04');assert.equal(row.provider_request_id,'request-fixture');assert.equal(row.result.outputReferences.structured.invalid,'raw model output');
      assert.equal(row.result.metadata.usageObservation.totalTokens,20);
      await withGenerationExecution(task.token,()=>executeReferenceModel(scope(task,'visual-1'),async()=>({status:'failed',metadata:{errorCode:'AI_PROVIDER_HTTP_ERROR'}})));
      assert.equal((await query("SELECT cost_amount FROM reference_model_requests WHERE task_id=$1 AND request_slot='visual-1'",[task.id]))!.rows[0].cost_amount,null);
    });
    await t.test('window parser replays malformed success locally without a second model call',async()=>{
      const task=await make();let calls=0;const windows=planReferenceVisuals(30);
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceModelJournalVersion:1}},evidence:{durationSeconds:30},sourceBytes:Buffer.from('window'),frames:windows.flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'}))),provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async()=>{calls++;return result();}}};
      for(let replay=0;replay<3;replay++)await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input)),error=>error instanceof HttpError&&error.code==='REFERENCE_WINDOW_INSUFFICIENT');
      assert.equal(calls,1);assert.equal((await query('SELECT cost_amount FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0].cost_amount,'0.04');
    });
    await t.test('motion-guided visual windows retain measured limitations and replay JSONB checkpoints without calls',async()=>{
      const task=await make(),sourceBytes=Buffer.from('motion fixture'),sourceSha256=createHash('sha256').update(sourceBytes).digest('hex');let calls=0;
      const sceneSurvey={version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds:30,sourceSha256,boundaries:[]};
      const motionSurvey={version:1 as const,method:'libvidstab-local-motion-8fps' as const,sampleRate:8 as const,measurementSize:256 as const,sourceSha256,processedSeconds:30,frames:240,bins:summarizeReferenceMotion(Array.from({length:240},(_,index)=>({index:index+1,vectors:index?[32,96,160,224].map(x=>({dx:index>16&&index<24?12:0,dy:0,x,y:96,size:32,contrast:.8,match:1})):[]})),30,[])};
      const windows=planMotionReferenceVisuals(30,[],motionSurvey);
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceModelJournalVersion:1,referenceMotionVersion:1,referenceSamplingVersion:2}},evidence:{durationSeconds:30,sceneSurvey,motionSurvey},sourceBytes,frames:windows.flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'}))),provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
        calls++;assert.equal(request.parameters.analysisEvidence.motionMeasurements.sampleRate,8);assert.equal(request.parameters.visualFrames.length,9);assert.equal(request.parameters.referenceModelRequestJournalVersion,1);
        return {status:'succeeded' as const,outputReferences:{structured:{scene:'局部观察，不能证明动作语义',creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'详情'},shots:[{visual:'观察',sourceStartSeconds:0,sourceEndSeconds:30}]}}};
      }}};
      const first=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));assert.equal(first.outputReferences.structured.visualCoverage.mode,'windowed-motion-and-scene-samples');assert.equal(first.outputReferences.structured.visualCoverage.continuousMotionObserved,false);assert.ok(first.outputReferences.structured.visualCoverage.motionMeasurements.trackedPairs>0);
      const restored=JSON.parse(JSON.stringify(input.evidence));restored.motionSurvey.bins=restored.motionSurvey.bins.map(bin=>Object.fromEntries(Object.entries(bin).reverse()));
      const second=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,evidence:restored}));assert.deepEqual(second,first);assert.equal(calls,1,'JSONB object ordering does not cause a new interpretation');
      restored.motionSurvey.bins[2].p90Displacement=.06;await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,evidence:restored})),{code:'ANALYSIS_BINDING_CHANGED'});assert.equal(calls,1);
    });
    await t.test('new observation receipts survive semantic rejection without another paid POST',async()=>{
      for(const valid of [false,true]){
        const task=await make(),sourceBytes=Buffer.from('observation fixture'),sourceSha256=createHash('sha256').update(sourceBytes).digest('hex');let calls=0;
        const sampleFrames=await Promise.all(planReferenceVisuals(30).flatMap(window=>window.timestamps.map(async(timestampSeconds,index)=>({timestampSeconds,dataUrl:'data:image/png;base64,'+(await sharp({create:{width:64,height:64,channels:3,background:{r:index*20,g:20,b:40}}}).png().toBuffer()).toString('base64')}))));
        const sceneSurvey={version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds:30,sourceSha256,boundaries:[]};
        const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceModelJournalVersion:1,referenceSamplingVersion:2,referenceObservationVersion:1}},
          evidence:{durationSeconds:30,sceneSurvey},sourceBytes,frames:sampleFrames,
          provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
            calls++;assert.match(request.parameters.userPrompt,/visualObservations/);
            return {status:'succeeded' as const,costAmountNumber:.01,costCurrency:'USD',outputReferences:{structured:{scene:'Sample observation',creativeMethod:{hookPattern:'Detail',pacing:'Natural',demonstration:'Inspect',conversion:'Learn'},shots:[{
              visual:'Cup',sourceStartSeconds:0,sourceEndSeconds:30,visualObservations:Object.fromEntries(['camera','action','performance','observedSubtitle'].map(dimension=>[dimension,{status:'sample-supported',description:'Local sample inference',evidenceTimestamps:dimension==='camera'||dimension==='action'?[0,valid ? .4 : 29.9]:[0]}]))}]}}};
          }}};
        if(valid){
          const first=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input)),second=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));
          assert.deepEqual(second,first);assert.equal(first.outputReferences.structured.visualCoverage.observationVersion,1);
          assert.equal(first.outputReferences.structured.visualObservationEvidence.frames.length,9);
          assert.match(first.outputReferences.structured.shots[0].action,/非连续验证/);
          await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,frames:input.frames.map((frame,index)=>index?frame:{...frame,dataUrl:input.frames[1].dataUrl})})),{code:'ANALYSIS_BINDING_CHANGED'});
        }else{
          for(let attempt=0;attempt<3;attempt++)await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input)),{code:'REFERENCE_OBSERVATION_EVIDENCE_INVALID'});
        }
        assert.equal(calls,1);assert.equal((await query('SELECT cost_amount FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0].cost_amount,'0.01');
      }
    });
    await t.test('600-second window aggregation and normalization preserve all 120 shots through the final tail',async()=>{
      const task=await make(600),sourceBytes=Buffer.from('600-second scene fixture'),sourceSha256=createHash('sha256').update(sourceBytes).digest('hex');let calls=0;
      const sampleImage='data:image/png;base64,'+(await sharp({create:{width:64,height:64,channels:3,background:'green'}}).png().toBuffer()).toString('base64');
      const motionSurvey={version:1 as const,method:'libvidstab-local-motion-8fps' as const,sampleRate:8 as const,measurementSize:256 as const,sourceSha256,processedSeconds:600,frames:4800,
        bins:summarizeReferenceMotion(Array.from({length:4800},(_,index)=>({index:index+1,vectors:[]})),600,[])};
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceModelJournalVersion:1,referenceSamplingVersion:2,referenceObservationVersion:1,referenceMotionVersion:1}},
        evidence:{durationSeconds:600,sceneSurvey:{version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds:600,sourceSha256,boundaries:[]},motionSurvey},sourceBytes,
        frames:planReferenceVisuals(600).flatMap(window=>window.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:sampleImage}))),
        provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
          calls++;const start=request.parameters.visualFrames[0].timestampSeconds;
          return {status:'succeeded' as const,outputReferences:{structured:{creativeMethod:{hookPattern:'Detail',pacing:'Natural',demonstration:'Inspect',conversion:'Learn'},shots:Array.from({length:6},(_,index)=>({
            sourceStartSeconds:start+index*5,sourceEndSeconds:start+(index+1)*5,visual:'Static fixture '+(start+index*5),
            visualObservations:Object.fromEntries(['camera','action','performance','observedSubtitle'].map(dimension=>[dimension,{status:'uncertain',description:'Unobserved between sparse samples',evidenceTimestamps:[]}]))}))}}};
        }}};
      const result=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));
      const output=normalizeReferenceGuidance(result.outputReferences.structured,600);
      assert.equal((output.visualCoverage as any).version,3);
      assert.equal((output.shots as any[]).length,120);assert.equal((output.shots as any[]).at(-1).sourceEndSeconds,600);
      assert.equal((output.referenceAnalysis as any).status,'available');assert.equal(calls,20);
      await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));assert.equal(calls,20,'all 20 saved window receipts are reused');
    });
    await t.test('fusion parser can restore a raw response even after the single chunk attempt was spent',async()=>{
      const task=await make();let calls=0;const run=await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'source-'+task.id,30));
      const input={run,generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceModelJournalVersion:1}},windows:[{id:'window-1',start:0,end:30,output:{scene:'observation'}}],binding:'fixture',provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async()=>{calls++;return result();}}};
      for(let replay=0;replay<3;replay++)await assert.rejects(()=>withGenerationExecution(task.token,()=>collectReferenceNarrative(input)),{code:'REFERENCE_FUSION_INVALID'});
      assert.equal(calls,1);assert.equal((await query("SELECT attempts FROM reference_analysis_chunks WHERE run_id=$1 AND kind='fusion'",[run.id]))!.rows[0].attempts,1);
    });
    await t.test('unknown result blocks every new slot and never expires into repeat permission',async()=>{
      for(const code of ['AI_PROVIDER_TIMEOUT','AI_PROVIDER_EMPTY_CONTENT','AI_PROVIDER_RETRYABLE_ERROR']){
        const task=await make();let calls=0;
        await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),async()=>{calls++;return {status:'failed',metadata:{errorCode:code}};})),{code:'REFERENCE_MODEL_EXECUTION_UNKNOWN'});
        await query("UPDATE reference_model_requests SET started_at=now()-interval '1 year' WHERE task_id=$1",[task.id]);
        for(const slot of ['visual-0','visual-1','narrative-global'])await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task,slot),async()=>{calls++;return result();})),{code:'REFERENCE_MODEL_EXECUTION_UNKNOWN'});
        assert.equal(calls,1);
      }
    });
    await t.test('concurrent owner cannot duplicate and replacement cannot save a late response',async()=>{
      const task=await make(),replacement=randomUUID();let calls=0;
      await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),async()=>{
        calls++;await assert.rejects(()=>executeReferenceModel(scope(task),async()=>{calls++;return result();}),{code:'REFERENCE_MODEL_EXECUTION_UNKNOWN'});
        await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,replacement]);return result();
      })),{code:'GENERATION_EXECUTION_REPLACED'});
      task.token=replacement;await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'source-'+task.id,30));
      await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),async()=>{calls++;return result();})),{code:'REFERENCE_MODEL_EXECUTION_UNKNOWN'});assert.equal(calls,1);
    });
    await t.test('changed prompt, invalid slot, expired lease, workspace and revoked account fail before execution',async()=>{
      const task=await make();let calls=0;const operation=async()=>{calls++;return result();};
      await withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),operation));
      await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel({...scope(task),binding:'b'.repeat(64)},operation)),{code:'REFERENCE_MODEL_BINDING_CHANGED'});
      for(const slot of ['visual-20','narrative-group-5','new-paid-attempt'])await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task,slot),operation)),{code:'REFERENCE_MODEL_SLOT_INVALID'});
      await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel({...scope(task),workspaceId:other},operation)),{code:'GENERATION_EXECUTION_REPLACED'});
      await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task),operation))),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      await query("UPDATE reference_analysis_runs SET lease_until=now()-interval '1 second' WHERE task_id=$1",[task.id]);
      await assert.rejects(()=>withGenerationExecution(task.token,()=>executeReferenceModel(scope(task,'visual-1'),operation)),{code:'REFERENCE_MODEL_LEASE_LOST'});assert.equal(calls,1);
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{await dispose();}
});
