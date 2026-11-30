import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { beginReferenceRun,claimReferenceChunk,finishReferenceChunk } from '../apps/server/src/modules/reference-analysis-runtime.ts';
import { repairReferenceAudio } from '../apps/server/src/modules/reference-audio-repair.ts';
test('local secondary recovery is bounded, replayable, source bound and never hides uncertain executions',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),savedFetch=globalThis.fetch,directory=mkdtempSync(join(tmpdir(),'secondary-repair-'));
  const primary='faster-whisper-large-v3-turbo',secondary='faster-whisper-small',revision='a'.repeat(64);
  let posts:string[]=[],mode='fallback',available=true,queryStatus='succeeded';
  let modelReads=0,changeRevision=false,onModelRead:(()=>Promise<void>)|undefined;
  const candidate=(text='真实口播',probability=.99)=>({segments:[{start:.75,end:1.45,text,words:[{word:text,start:.75,end:1.45,probability}]}]});
  globalThis.fetch=async(url,options)=>{
    const path=String(url);assert.ok(path.startsWith('http://speech.invalid/v1/'));
    if(path.endsWith('/models')){
      modelReads++;await onModelRead?.();
      return Response.json({data:available?[{id:secondary,capability:'transcription',owned_by:'local',fallback_for:primary,revision:changeRevision&&modelReads>1?'b'.repeat(64):revision}]:[]});
    }
    if(options?.method!=='POST')return Response.json({status:queryStatus,...(queryStatus==='succeeded'?{result:candidate()}:{} )});
    const model=String((options.body as FormData).get('model'));posts.push(model);
    if((mode==='unknown-primary'&&model===primary)||(mode==='unknown-secondary'&&model===secondary))throw new Error('lost response');
    if(mode==='failed-primary'&&model===primary)return Response.json({detail:'failed fixture'},{status:422});
    return Response.json(candidate(mode==='sensitive'&&model===secondary?'真实口播19元':'真实口播',model===primary&&mode!=='primary-good'?.5:.99));
  };
  try{
    const file=join(directory,'source.mov');execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=10','-c:a','pcm_s16le',file],{windowsHide:true,timeout:20000});const bytes=readFileSync(file);
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    const make=async()=>{
      const taskId=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token) VALUES($1,$2,'frame-analysis','running',$3,'{\"analysisPipelineVersion\":3}'::jsonb,$4)",[taskId,workspace,randomUUID(),token]);
      await withGenerationExecution(token,()=>beginReferenceRun(taskId,workspace,'fixture-'+taskId,10));
      return {token,taskId,workspaceId:workspace,bytes,duration:10,config:{workspaceId:workspace,baseUrl:'http://speech.invalid/v1',apiKey:'fixture',configId:'fixture',transcriptionModel:primary,speechModel:'',voice:''},transcript:{text:'真实扣播',segments:[{start:.9,end:1.6,text:'真实扣播'}]},report:{skill:'fixture',status:'completed' as const,checkedAt:'2026-11-27',model:'fixture',corrections:[],issues:[{index:0,kind:'recognition' as const,message:'识别疑点'}],references:{status:'no-evidence' as const,items:[]}},secondaryAsrVersion:1 as const};
    };
    await t.test('one primary and one secondary recover, replaying never adds requests',async()=>{
      const input=await make(),before=posts.length;mode='fallback';const first=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(first.changed,true);assert.equal(first.transcript.text,'真实口播');assert.equal(first.repairs[0].engine,'secondary');assert.deepEqual(posts.slice(before),[primary,secondary]);
      assert.deepEqual(await withGenerationExecution(input.token,()=>repairReferenceAudio(input)),first);assert.equal(posts.length,before+2);
      const chunks=(await query("SELECT kind,attempts FROM reference_analysis_chunks WHERE run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1) ORDER BY kind",[input.taskId]))!.rows;assert.deepEqual(chunks,[{kind:'primary-repair',attempts:1},{kind:'secondary-repair',attempts:1}]);
    });
    await t.test('supported primary needs no backup, missing backup stays explicit, sensitive conflicts never change original',async()=>{
      for(const variant of ['primary-good','missing','sensitive']){
        const input=await make(),before=posts.length;mode=variant;available=variant!=='missing';
        const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(result.changed,variant==='primary-good');assert.equal(posts.length-before,variant==='sensitive'?2:1);
        if(variant!=='primary-good')assert.equal(result.transcript.text,'真实扣播');
      }available=true;
    });
    await t.test('confirmed primary failure may fall back once and failed receipt is reusable',async()=>{
      const input=await make(),before=posts.length;mode='failed-primary';const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(result.changed,true);await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(posts.length,before+2);
    });
    await t.test('unknown primary blocks backup until original execution is confirmed',async()=>{
      const input=await make(),before=posts.length;mode='unknown-primary';await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio(input)),{code:'ANALYSIS_EXECUTION_UNKNOWN'});assert.deepEqual(posts.slice(before),[primary]);
      mode='fallback';queryStatus='succeeded';const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(result.changed,true);assert.equal(posts.length,before+1);
    });
    await t.test('unknown secondary is queried after owner replacement, never uploaded again',async()=>{
      const input=await make(),before=posts.length;mode='unknown-secondary';await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio(input)),{code:'ANALYSIS_EXECUTION_UNKNOWN'});assert.equal(posts.length,before+2);
      input.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[input.taskId,input.token]);mode='fallback';queryStatus='succeeded';assert.equal((await withGenerationExecution(input.token,()=>repairReferenceAudio(input))).changed,true);assert.equal(posts.length,before+2);
    });
    await t.test('an unchanged but acoustically supported sentence is returned for another semantic review',async()=>{
      const input=await make();input.transcript.text='真实口播';input.transcript.segments[0].text='真实口播';mode='primary-good';const before=posts.length;
      const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));
      assert.equal(result.changed,false);assert.deepEqual(result.supportedIndices,[0]);assert.equal(posts.length,before+1);
    });
    await t.test('even a supported primary binds the source and configuration before the first request',async()=>{
      const input=await make(),before=posts.length;mode='primary-good';
      await withGenerationExecution(input.token,()=>repairReferenceAudio(input));
      await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio({...input,bytes:Buffer.concat([input.bytes,Buffer.from('changed')])})),{code:'ANALYSIS_BINDING_CHANGED'});
      await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio({...input,config:{...input.config,apiKey:'changed'}})),{code:'ANALYSIS_BINDING_CHANGED'});
      assert.equal(posts.length,before+1);
    });
    await t.test('primary and secondary share the boundary eight-request recovery budget',async()=>{
      const input=await make(),before=posts.length;mode='fallback';
      await withGenerationExecution(input.token,async()=>{
        const run=await beginReferenceRun(input.taskId,workspace,'fixture-'+input.taskId,10);
        for(let i=0;i<7;i++){
          const chunk=await claimReferenceChunk(run,{key:'budget-'+i,start:0,end:1,inputStart:0,inputEnd:1},'boundary');
          await finishReferenceChunk(run,chunk.id,{segments:[]});
        }
      });
      for(let replay=0;replay<2;replay++){
        const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(result.budgetExceeded,true);assert.equal(result.changed,false);
        assert.equal(posts.length,before+1);
      }
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_analysis_chunks WHERE run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1)',[input.taskId]))!.rows[0].n,8);
    });
    await t.test('pinned capability changes never upload to another revision or retry primary',async()=>{
      const input=await make(),before=posts.length;mode='fallback';modelReads=0;changeRevision=true;
      try{
        for(let replay=0;replay<2;replay++){
          const result=await withGenerationExecution(input.token,()=>repairReferenceAudio(input));assert.equal(result.changed,false);assert.equal(posts.length,before+1);
        }
      }finally{changeRevision=false;}
    });
    await t.test('workspace mismatch and stale ownership cannot discover or upload; ownership is rechecked after capability lookup',async()=>{
      const input=await make(),before=posts.length,reads=modelReads;mode='fallback';
      await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio({...input,workspaceId:randomUUID()})),{code:'ANALYSIS_RUN_REQUIRED'});
      await assert.rejects(()=>withGenerationExecution(randomUUID(),()=>repairReferenceAudio(input)),{code:'GENERATION_EXECUTION_REPLACED'});
      assert.equal(posts.length,before);assert.equal(modelReads,reads);
      modelReads=0;onModelRead=async()=>{if(modelReads===2)await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[input.taskId,randomUUID()]);};
      try{await assert.rejects(()=>withGenerationExecution(input.token,()=>repairReferenceAudio(input)),{code:'ANALYSIS_LEASE_LOST'});assert.deepEqual(posts.slice(before),[primary]);}
      finally{onModelRead=undefined;}
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{globalThis.fetch=savedFetch;rmSync(directory,{recursive:true,force:true});await dispose();}
});
