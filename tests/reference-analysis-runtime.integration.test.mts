import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { beginReferenceRun,claimReferenceChunk,finishReferenceChunk,collectChunkedTranscript } from '../apps/server/src/modules/reference-analysis-runtime.ts';
import { planReferenceAudio } from '../apps/server/src/infrastructure/reference-analysis-policy.ts';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.ts';
import { recoverInterruptedGenerations } from '../apps/server/src/modules/generation-recovery.ts';
import { collectWindowedUnderstanding } from '../apps/server/src/modules/reference-visual-runtime.ts';
import { planAdaptiveReferenceVisuals } from '../apps/server/src/infrastructure/reference-scene-survey.ts';
import { collectReferenceNarrative } from '../apps/server/src/modules/reference-narrative-runtime.ts';
import { planReferenceVisuals } from '../apps/server/src/infrastructure/reference-visual-policy.ts';
import { repairReferenceAudio } from '../apps/server/src/modules/reference-audio-repair.ts';
import { correctionCatalogFingerprint,loadLearnedCorrections,rememberAcousticNames } from '../apps/server/src/modules/transcript-correction-memory.ts';

test('chunked reference runtime: full duration, bounded recovery, restart fencing and legacy deadlines',{
  skip:!process.env.DATABASE_URL,timeout:180000,
},async t=>{
  const dispose=await billingTestDatabase();
  const org=randomUUID(),workspace=randomUUID(),other=randomUUID();
  let calls=0,failNext=false,dropNext=false,queries=0,queryMode='success';
  let customTranscript:(()=>unknown)|null=null;
  let customQuery:unknown=null,dropAtCall:number|null=null;
  const transcript={segments:[{start:.9,end:1.6,text:'真实口播',words:[{word:'真实口播',start:.9,end:1.6,probability:.99}]}]};
  const server=createServer(async(req,res)=>{
    if(req.method==='GET') {
      queries++;
      assert.ok(req.url!.startsWith('/v1/audio/transcriptions/'));
      assert.match(req.url!.split('/').at(-1)!,/^[a-f0-9]{64}$/);
      assert.equal(req.headers.authorization,'Bearer fixture');
      res.setHeader('content-type','application/json');
      if(queryMode==='unsupported'){res.statusCode=404;res.end('{}');return;}
      if(queryMode==='failed'){res.end(JSON.stringify({status:'failed',http_status:503}));return;}
      res.end(JSON.stringify({status:'succeeded',result:customQuery??transcript}));return;
    }
    assert.equal(req.url,'/v1/audio/transcriptions');
    assert.equal(req.headers.authorization,'Bearer fixture');
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const body=Buffer.concat(chunks).toString('latin1');
    assert.ok(body.includes('timestamp_granularities[]'));
    assert.ok(body.includes('audio/wav'));
    calls++;
    if(dropAtCall===calls){dropAtCall=null;req.socket.destroy();return;}
    if(dropNext){dropNext=false;req.socket.destroy();return;}
    if(failNext){failNext=false;res.end('{}');return;}
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(customTranscript?customTranscript():transcript));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+(server.address() as any).port;
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Chunk fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    const makeTask=async(version=3)=>{
      const id=randomUUID(),token=randomUUID();
      await query(
        `INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,execution_heartbeat_at,started_at)
        VALUES($1,$2,'frame-analysis','running',$3,$4::jsonb,$5,now(),now())`,
        [id,workspace,randomUUID(),JSON.stringify({workflowVersion:2,analysisPipelineVersion:version,renderMode:'ai-original'}),token]);
      return{id,token};
    };
    const config={workspaceId:workspace,configId:'fixture',baseUrl,apiKey:'fixture',transcriptionModel:'fixture',speechModel:'',voice:''};
    const bytes=(duration:number,filter='sine=frequency=440:sample_rate=16000',codec='pcm_s16le')=>{
      const directory=mkdtempSync(join(tmpdir(),'chunk-source-')),file=join(directory,'source.mov');
      try{
        execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',filter,'-t',String(duration),'-c:a',codec,file],{windowsHide:true,timeout:30000});
        return readFileSync(file);
      }finally{rmSync(directory,{recursive:true,force:true});}
    };
    await t.test('native silence skips ASR with source-bound evidence, but very quiet nonzero audio still reaches ASR',async()=>{
      const task=await makeTask(),before=calls;
      const input={taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(50,'anullsrc=r=48000:cl=stereo'),duration:50,config,nativeSilenceVersion:1 as const};
      const first=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));assert.equal(first.noSpeech,true);assert.equal(first.noSpeechReason,'verified-digital-silence');assert.equal(first.transcript.segments.length,0);assert.equal(calls,before);
      assert.equal(first.audioSilenceEvidence?.channels,2);assert.equal(first.audioSilenceEvidence?.sampleRate,48000);
      assert.deepEqual(await withGenerationExecution(task.token,()=>collectChunkedTranscript(input)),{...first,coverageManifest:{...first.coverageManifest,reusedChunkCount:first.coverageManifest.processedChunkCount}});assert.equal(calls,before);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
      const quiet=await makeTask();const recognized=await withGenerationExecution(quiet.token,()=>collectChunkedTranscript({...input,taskId:quiet.id,bytes:bytes(2,'aevalsrc=0.0000001*sin(2*PI*440*t):s=48000','pcm_f32le'),duration:2}));
      assert.equal(recognized.noSpeech,undefined);assert.equal(calls,before+1);assert.ok(recognized.transcript.text);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[quiet.id]);
    });
    await t.test('ambiguous boundary re-listens only its affected chunk, preserves words and reuses evidence',async()=>{
      const task=await makeTask(),before=calls;let response=0;
      const word=(word:string,start:number,end:number)=>({word,start,end,probability:.99});
      const raw={segments:[{start:24.5,end:25.5,text:'好看'}]};
      const second={segments:[{start:.85,end:24.8,text:'看结尾',words:[word('看',.85,1.25),word('结尾',24,24.8)]}]};
      const candidate={segments:[{start:24.5,end:25.5,text:'好看',words:[word('好',24.5,24.9),word('看',25.1,25.5)]}]};
      customTranscript=()=>[raw,second,candidate][response++];
      try{
        const input={taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(50),duration:50,config,boundaryRecoveryVersion:1 as const};
        const first=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));assert.equal(calls,before+3);assert.equal(first.transcript.text,'好 看结尾');
        const again=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));assert.equal(again.transcript.text,first.transcript.text);assert.equal(calls,before+3);
        assert.deepEqual((await query("SELECT attempts,status FROM reference_analysis_chunks WHERE kind='boundary' AND run_id=$1",[first.coverageManifest.runId]))!.rows,[{attempts:1,status:'succeeded'}]);
      }catch(error){
        const chunks=(await query('SELECT kind,start_seconds,end_seconds,input_start_seconds,input_end_seconds,status,attempts,error_code FROM reference_analysis_chunks WHERE run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1) ORDER BY started_at',[task.id]))!.rows;
        throw new Error(JSON.stringify({fixtureResponses:response,chunks}),{cause:error});
      }finally{customTranscript=null;await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);}
    });
    await t.test('boundary candidate conflicts remain stopped without more POSTs, and share the eight-repair cap',async()=>{
      const task=await makeTask(),before=calls;let response=0;
      const raw={segments:[{start:24.5,end:25.5,text:'好看'}]},word=(word:string,start:number,end:number)=>({word,start,end,probability:.99});
      const second={segments:[{start:.85,end:1.25,text:'看',words:[word('看',.85,1.25)]}]};
      customTranscript=()=>[raw,second,{segments:[{start:24.5,end:25.5,text:'19元',words:[word('19元',24.5,25.5)]}]}][response++];
      try{
        const input={taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(50),duration:50,config,boundaryRecoveryVersion:1 as const};
        for(let i=0;i<2;i++)await assert.rejects(()=>withGenerationExecution(task.token,()=>collectChunkedTranscript(input)),{code:'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN'});
        assert.equal(calls,before+3);
        const runId=(await query('SELECT id FROM reference_analysis_runs WHERE task_id=$1',[task.id]))!.rows[0].id;
        const binding=(await query('SELECT binding FROM reference_analysis_runs WHERE id=$1',[runId]))!.rows[0].binding;
        const run=await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,binding,50));
        for(let i=0;i<7;i++)await withGenerationExecution(task.token,()=>claimReferenceChunk(run,{key:'other-'+i,start:1,end:2,inputStart:0,inputEnd:3},'repair'));
        await assert.rejects(()=>withGenerationExecution(task.token,()=>claimReferenceChunk(run,{key:'over-budget',start:1,end:2,inputStart:0,inputEnd:3},'boundary')),{code:'ANALYSIS_REPAIR_BUDGET_EXCEEDED'});
      }finally{customTranscript=null;await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task.id]);}
    });
    await t.test('lost boundary request is queried after owner replacement and never uploaded twice',async()=>{
      const task=await makeTask(),before=calls;let response=0;const word=(word:string,start:number,end:number)=>({word,start,end,probability:.99});
      const raw={segments:[{start:24.5,end:25.5,text:'好看'}]},second={segments:[{start:.85,end:1.25,text:'看',words:[word('看',.85,1.25)]}]};
      customTranscript=()=>[raw,second][response++];dropAtCall=before+3;queryMode='unsupported';
      try{
        const input={taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(50),duration:50,config,boundaryRecoveryVersion:1 as const};
        await assert.rejects(()=>withGenerationExecution(task.token,()=>collectChunkedTranscript(input)),{code:'ANALYSIS_EXECUTION_UNKNOWN'});assert.equal(calls,before+3);
        customQuery={segments:[{start:24.5,end:25.5,text:'好看',words:[word('好',24.5,24.9),word('看',25.1,25.5)]}]};queryMode='success';task.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,task.token]);
        const result=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));assert.equal(result.transcript.text,'好 看');assert.equal(calls,before+3);
      }finally{customTranscript=null;customQuery=null;dropAtCall=null;queryMode='success';await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);}
    });
    await t.test('95 second source is processed in four chunks; one malformed response retries only its chunk',async()=>{
      const task=await makeTask(),source=bytes(95.333),before=calls;
      failNext=true;
      const input={taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:source,duration:95.333,config};
      const first=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));
      assert.equal(first.coverageManifest.processedChunkCount,4);
      assert.equal(calls-before,5);
      assert.equal(first.coverageManifest.completedSeconds,input.duration);
      assert.ok(first.transcript.segments.at(-1)!.start>=75);
      const saved=await withGenerationExecution(task.token,()=>collectChunkedTranscript(input));
      assert.equal(calls-before,5);
      assert.equal(saved.coverageManifest.reusedChunkCount,4);
      assert.deepEqual(saved.transcript,first.transcript);
      const attempts=(await query('SELECT attempts FROM reference_analysis_chunks WHERE run_id=$1 ORDER BY start_seconds',[first.coverageManifest.runId]))!.rows.map(r=>r.attempts);
      assert.deepEqual(attempts,[2,1,1,1]);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('600 second primary plan reaches the end with 24 distinct persisted results',async()=>{
      const task=await makeTask();
      const before=calls;
      const result=await withGenerationExecution(task.token,()=>collectChunkedTranscript({taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(600),duration:600,config}));
      const run={id:result.coverageManifest.runId};
      assert.equal(calls-before,24);
      assert.equal(result.coverageManifest.completedSeconds,600);
      assert.ok(result.transcript.segments.at(-1)!.start>=575);
      const coverage=(await query("SELECT count(*)::int AS total,min(start_seconds) AS start,max(end_seconds) AS end FROM reference_analysis_chunks WHERE run_id=$1 AND status='succeeded'",[run.id]))!.rows[0];
      assert.deepEqual(coverage,{total:24,start:0,end:600});
      await assert.rejects(withGenerationExecution(task.token,()=>beginReferenceRun(task.id,other,'six-hundred',600)),{code:'GENERATION_EXECUTION_REPLACED'});
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('replacement execution fences old writes and quarantines unknown upstream work',async()=>{
      const task=await makeTask(),plans=planReferenceAudio(50);
      const old=await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'fence',50));
      const completed=await claimReferenceChunk(old,plans[0]);await finishReferenceChunk(old,completed.id,{silent:true,transcript:null});
      const uncertain=await claimReferenceChunk(old,plans[1]);
      const token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,token]);
      const resumed=await withGenerationExecution(token,()=>beginReferenceRun(task.id,workspace,'fence',50));
      assert.equal((await claimReferenceChunk(resumed,plans[0])).reused,true);
      await assert.rejects(finishReferenceChunk(old,uncertain.id,{silent:true,transcript:null}),{code:'ANALYSIS_LEASE_LOST'});
      await assert.rejects(claimReferenceChunk(resumed,plans[1]),{code:'ANALYSIS_EXECUTION_UNKNOWN'});
      assert.equal((await query('SELECT attempts,status FROM reference_analysis_chunks WHERE id=$1',[uncertain.id]))!.rows[0].attempts,1);
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[task.id]);
    });
    await t.test('lost response queries saved result without resubmitting or holding enterprise slot',async()=>{
      const task=await makeTask(),before=calls,beforeQueries=queries;
      dropNext=true;queryMode='success';
      const result=await withGenerationExecution(task.token,()=>collectChunkedTranscript({taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(10),duration:10,config}));
      assert.equal(calls-before,1);assert.equal(queries-beforeQueries,1);
      assert.equal(result.transcript.text,'真实口播');
      const chunks=(await query('SELECT status,attempts FROM reference_analysis_chunks WHERE run_id=$1',[result.coverageManifest.runId]))!.rows;
      assert.deepEqual(chunks,[{status:'succeeded',attempts:1}]);
      assert.equal((await query("SELECT count(*)::int AS n FROM enterprise_speech_jobs WHERE workspace_id=$1 AND status='running'",[workspace]))!.rows[0].n,0);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('unqueryable lost request stops without a second POST',async()=>{
      const task=await makeTask(),before=calls;
      dropNext=true;queryMode='unsupported';
      await assert.rejects(withGenerationExecution(task.token,()=>collectChunkedTranscript({taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(10),duration:10,config})),{code:'ANALYSIS_EXECUTION_UNKNOWN'});
      assert.equal(calls-before,1);
      const chunk=(await query('SELECT status,attempts FROM reference_analysis_chunks WHERE run_id IN (SELECT id FROM reference_analysis_runs WHERE task_id=$1)',[task.id]))!.rows[0];
      assert.deepEqual(chunk,{status:'unknown-execution',attempts:1});
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task.id]);
      await query("UPDATE enterprise_speech_jobs SET status='failed',finished_at=now() WHERE workspace_id=$1 AND status IN ('running','unknown-execution')",[workspace]);
      queryMode='success';
    });
    await t.test('confirmed upstream failure permits only the bounded next attempt',async()=>{
      const task=await makeTask(),before=calls;dropNext=true;queryMode='failed';
      const result=await withGenerationExecution(task.token,()=>collectChunkedTranscript({taskId:task.id,workspaceId:workspace,videoId:'video',assetId:'asset',bytes:bytes(10),duration:10,config}));
      assert.equal(calls-before,2);
      assert.equal((await query('SELECT attempts FROM reference_analysis_chunks WHERE run_id=$1',[result.coverageManifest.runId]))!.rows[0].attempts,2);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);queryMode='success';
    });
    await t.test('parent deadline is terminal even with a fresh heartbeat',async()=>{
      const task=await makeTask();
      const run=await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'budget',10));
      await query("UPDATE reference_analysis_runs SET deadline_at=now()-interval '1 second' WHERE id=$1",[run.id]);
      await sweepTimedOutGenerationTasks();
      const saved=(await query('SELECT status,error_code,error_message FROM generation_tasks WHERE id=$1',[task.id]))!.rows[0];
      assert.equal(saved.status,'failed');assert.equal(saved.error_code,'ANALYSIS_BUDGET_EXCEEDED');
      assert.ok(!saved.error_message.includes('10 分钟'));
    });
    await t.test('visual windows persist independently, retain absolute evidence and resume without calls',async()=>{
      const task=await makeTask(),windows=planReferenceVisuals(95.333);let requests=0;
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'vision-fixture',inputReferences:{},parameters:{workflowVersion:2,renderMode:'ai-original'}},
        evidence:{durationSeconds:95.333,videoId:'fixture',inputAssetId:'fixture'},sourceBytes:Buffer.from('visual source'),
        frames:windows.flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'}))),
        provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
          const w=windows[requests++];
          assert.equal(request.parameters.visualFrames.length,w.timestamps.length);
          assert.ok(request.parameters.userPrompt.includes('原片绝对秒数'));
          return{status:'succeeded' as const,outputReferences:{structured:{scene:'可观察展示',creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解详情'},
            shots:[{visual:'局部观察',camera:'相邻帧局部变化，不证明完整运镜',sourceStartSeconds:w.start,sourceEndSeconds:w.end}]}}};
        }}};
      const first=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));
      assert.equal(requests,4);
      assert.equal(first.outputReferences.structured.visualCoverage.continuousMotionObserved,false);
      assert.equal(first.outputReferences.structured.shots.at(-1).sourceEndSeconds,95.333);
      const second=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));
      assert.equal(requests,4);assert.deepEqual(second.outputReferences,first.outputReferences);
      await assert.rejects(withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,generation:{...input.generation,model:'changed'}})),{code:'ANALYSIS_BINDING_CHANGED'});
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('window understanding receives only local OCR as auxiliary evidence and binds its version',async()=>{
      const task=await makeTask(),windows=planReferenceVisuals(60);let calls=0;
      const subtitleEvidence={status:'available',model:'rapidocr-zh',coverage:{version:1,complete:true,processedSeconds:60,sampleInterval:.5,sampleCount:120,region:'lower-40-93-percent'},segments:[{start:0,end:2,text:'包装观察',confidence:.9},{start:58,end:60,text:'片尾观察',confidence:.9}]};
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{referenceSubtitleVersion:1}},evidence:{durationSeconds:60,videoId:'fixture',inputAssetId:'fixture',subtitleEvidence,transcript:{segments:[{start:0,end:2,text:'原音不改'}]}},sourceBytes:Buffer.from('OCR visual fixture'),frames:windows.flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'}))),provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
        const window=windows[calls++],local=request.parameters.analysisEvidence.subtitleEvidence;
        assert.equal(local.segments.length,1);assert.equal(local.segments[0].text,calls===1?'包装观察':'片尾观察');assert.match(local.instruction,/不是字幕轨或原音/);
        if(calls===1)assert.equal(request.parameters.analysisEvidence.transcript.segments[0].text,'原音不改');
        return {status:'succeeded' as const,outputReferences:{structured:{scene:'实物展示',creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解详情'},shots:[{visual:'局部观察',sourceStartSeconds:window.start,sourceEndSeconds:window.end}]}}};
      }}};
      await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));assert.equal(calls,2);
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,evidence:{...input.evidence,subtitleEvidence:{...subtitleEvidence,segments:[]}}})),{code:'ANALYSIS_BINDING_CHANGED'});assert.equal(calls,2);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('adaptive scene evidence binds saved visual requests and rejects changed cuts or missing samples',async()=>{
      const task=await makeTask(),bytes=Buffer.from('scene fixture'),survey={version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds:8,sourceSha256:createHash('sha256').update(bytes).digest('hex'),boundaries:[{time:6,score:80}]};
      const frameSampling={method:'presentation-resample-8fps',sampleRate:8,sourceSha256:survey.sourceSha256,maxTemporalErrorSeconds:.25,holdsRepeatedFrames:true};
      const windows=planAdaptiveReferenceVisuals(8,survey.boundaries);let calls=0;
      const input={generation:{workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{workflowVersion:2,referenceSamplingVersion:2}},
        evidence:{durationSeconds:8,sceneSurvey:survey,frameSampling},sourceBytes:bytes,frames:windows.flatMap(window=>window.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'}))),
        provider:{name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{calls++;assert.ok(request.parameters.userPrompt.includes('像素场景变化'));assert.match(request.parameters.userPrompt,/重复保持原帧/);assert.deepEqual(request.parameters.analysisEvidence.frameSampling,frameSampling);return{status:'succeeded' as const,outputReferences:{structured:{scene:'实物观察',creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解'},shots:[{visual:'观察',sourceStartSeconds:0,sourceEndSeconds:8}]}}};}}};
      const first=await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));assert.equal(calls,1);assert.equal(first.outputReferences.structured.visualCoverage.mode,'windowed-scene-adaptive-samples');
      assert.deepEqual(first.outputReferences.structured.visualCoverage.frameSampling,frameSampling);
      await withGenerationExecution(task.token,()=>collectWindowedUnderstanding(input));assert.equal(calls,1);
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,evidence:{...input.evidence,frameSampling:undefined}})),{code:'ANALYSIS_BINDING_CHANGED'});
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,evidence:{...input.evidence,frameSampling:{...frameSampling,sourceSha256:'b'.repeat(64)}}})),/采样恢复凭据/);assert.equal(calls,1);
      const changed={...input,evidence:{...input.evidence,sceneSurvey:{...survey,boundaries:[{time:5,score:80}]}}};
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding(changed)),{code:'REFERENCE_WINDOW_FRAMES_MISSING'});
      const changedWindows=planAdaptiveReferenceVisuals(8,changed.evidence.sceneSurvey.boundaries);
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...changed,frames:changedWindows.flatMap(window=>window.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/jpeg;base64,fixture'})))})),{code:'ANALYSIS_BINDING_CHANGED'});
      assert.equal(calls,1,'neither missing revised samples nor a valid changed binding may repeat a saved request');
      await assert.rejects(()=>withGenerationExecution(task.token,()=>collectWindowedUnderstanding({...input,sourceBytes:Buffer.from('changed')})),/源文件/);
      const fresh=await makeTask();await assert.rejects(()=>withGenerationExecution(fresh.token,()=>collectWindowedUnderstanding({...input,generation:{...input.generation,taskId:fresh.id},frames:input.frames.slice(1)})),{code:'REFERENCE_WINDOW_FRAMES_MISSING'});assert.equal(calls,1);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=ANY($1::uuid[])",[[task.id,fresh.id]]);
    });
    await t.test('600 second narrative uses five groups and one full-film fusion, reuses persisted results and quarantines unknown calls',async()=>{
      const task=await makeTask();let requests=0;
      const run=await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'narrative-fixture',600));
      const windows=planReferenceVisuals(600).map((window,i)=>({id:'window-'+(i+1),start:window.start,end:window.end,output:{scene:'实物观察，未覆盖动作保持未知'}}));
      const generation={workspaceId:workspace,taskId:task.id,taskType:'frame-analysis',provider:'fixture',model:'vision-fixture',inputReferences:{},parameters:{}};
      const provider={name:'fixture',capabilities:{taskTypes:['frame-analysis']},generate:async request=>{
        requests++;const data=JSON.parse(request.parameters.userPrompt),scopes=data.scopes;
        assert.equal(data.operation,'reference-narrative-fusion');assert.equal(request.parameters.visualFrames,undefined);
        return {status:'succeeded' as const,costAmountNumber:.01,costCurrency:'CNY',outputReferences:{structured:{version:1,summary:'问题引导演示与结尾',
          stages:[{title:'观察归纳',description:'分段证据前后承接，采样外动作未知',start:scopes[0].start,end:scopes.at(-1).end,evidenceRefs:scopes.map(s=>s.id)}],
          creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解详情',reusableTechniques:['对照'],avoidCopying:['原台词']},limitations:['未观察连续动态']}}};
      }};
      const input={run,provider,generation,windows,binding:'fixture'};
      const first=await withGenerationExecution(task.token,()=>collectReferenceNarrative(input));
      assert.equal(requests,6);assert.equal(first.maximumCalls,6);assert.equal(first.output.stages.at(-1).end,600);assert.equal(first.cost,.060000000000000005);
      assert.deepEqual(await withGenerationExecution(task.token,()=>collectReferenceNarrative(input)),first);assert.equal(requests,6);
      await assert.rejects(withGenerationExecution(task.token,()=>collectReferenceNarrative({...input,binding:'changed'})),{code:'ANALYSIS_BINDING_CHANGED'});
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);

      const unknown=await makeTask();let lostRequests=0;
      const lostRun=await withGenerationExecution(unknown.token,()=>beginReferenceRun(unknown.id,workspace,'narrative-lost',30));
      const lost={...input,run:lostRun,generation:{...generation,taskId:unknown.id},windows:windows.slice(0,1),provider:{...provider,generate:async()=>{lostRequests++;throw Object.assign(new Error('lost response'),{code:'AI_PROVIDER_NETWORK_ERROR'});}}};
      await assert.rejects(withGenerationExecution(unknown.token,()=>collectReferenceNarrative(lost)),{code:'AI_PROVIDER_NETWORK_ERROR'});
      await assert.rejects(withGenerationExecution(unknown.token,()=>collectReferenceNarrative(lost)),{code:'ANALYSIS_EXECUTION_UNKNOWN'});
      assert.equal(lostRequests,1,'uncertain fusion must not create another charge');
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[unknown.id]);
    });
    await t.test('local repair retains raw timing, saves the candidate and does not repeat successful recognition',async()=>{
      const task=await makeTask(),before=calls;
      await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'repair fixture',10));
      const transcript={text:'真实扣播',segments:[{start:.9,end:1.6,text:'真实扣播'}]};
      const report={skill:'fixture',checkedAt:new Date().toISOString(),status:'completed' as const,model:'fixture',corrections:[],
        issues:[{index:0,kind:'recognition' as const,message:'同音疑点'}],references:{status:'no-evidence' as const,items:[]}};
      const input={taskId:task.id,workspaceId:workspace,bytes:bytes(10),duration:10,config,transcript,report};
      const repaired=await withGenerationExecution(task.token,()=>repairReferenceAudio(input));
      assert.equal(repaired.changed,true);assert.equal(repaired.transcript.text,'真实口播');assert.equal(calls-before,1);
      assert.equal(repaired.transcript.segments[0].start,.9);assert.equal(repaired.transcript.segments[0].end,1.6);
      assert.equal(input.transcript.text,'真实扣播');
      const reused=await withGenerationExecution(task.token,()=>repairReferenceAudio(input));
      assert.deepEqual(reused.transcript,repaired.transcript);assert.equal(calls-before,1);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('automatic name memory needs two independent sources and never crosses workspace, catalog revision or expiry',async()=>{
      const product={id:randomUUID(),title:'尔木萄',brand:'尔木萄'};
      await query("INSERT INTO products(id,workspace_id,title,metadata,status) VALUES($1,$2,$3,$4::jsonb,'active')",[product.id,workspace,product.title,JSON.stringify({brand:product.brand})]);
      const task=await makeTask();
      const before={segments:[{start:0,end:2,text:'这个耳木桃很好用'}]},after={segments:[{start:0,end:2,text:'这个尔木萄很好用'}]};
      const repairs=[{index:0,eligible:true,highConfidence:true,tokensPreserved:true,candidate:after.segments[0].text,chunkId:'fixture'}];
      const input={workspaceId:workspace,taskId:task.id,product,before,after,repairs,issues:[]};
      await assert.rejects(()=>withGenerationExecution(randomUUID(),()=>rememberAcousticNames({...input,source:Buffer.from('stale owner')})),error=>error instanceof Error&&'code' in error&&error.code==='GENERATION_EXECUTION_REPLACED');
      await assert.rejects(()=>withGenerationExecution(task.token,()=>rememberAcousticNames({...input,product:{...product,title:'Changed title'},source:Buffer.from('changed catalog')})),error=>error instanceof Error&&'code' in error&&error.code==='REFERENCE_MEMORY_CATALOG_CHANGED');
      await withGenerationExecution(task.token,()=>rememberAcousticNames({...input,source:Buffer.from('source one')}));
      assert.equal((await loadLearnedCorrections(workspace,product)).length,0);
      await withGenerationExecution(task.token,()=>rememberAcousticNames({...input,source:Buffer.from('source one')}));
      assert.equal((await loadLearnedCorrections(workspace,product)).length,0);
      await withGenerationExecution(task.token,()=>rememberAcousticNames({...input,source:Buffer.from('source two')}));
      assert.equal((await loadLearnedCorrections(workspace,product))[0].corrected,'尔木萄');
      assert.equal((await loadLearnedCorrections(other,product)).length,0);
      assert.equal((await loadLearnedCorrections(workspace,{...product,title:'新商品'})).length,0);
      assert.notEqual(correctionCatalogFingerprint(product),correctionCatalogFingerprint({...product,title:'新商品'}));
      await query("UPDATE reference_name_observations SET expires_at=now()-interval '1 second' WHERE product_id=$1",[product.id]);
      assert.equal((await loadLearnedCorrections(workspace,product)).length,0);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task.id]);
    });
    await t.test('v3 healthy execution survives ten minutes, while old v2 still times out',async()=>{
      const current=await makeTask(),old=await makeTask(2);
      await query("UPDATE generation_tasks SET started_at=now()-interval '11 minutes',updated_at=now(),execution_heartbeat_at=now() WHERE id=ANY($1::uuid[])",[[current.id,old.id]]);
      await sweepTimedOutGenerationTasks();
      const states=(await query('SELECT id,status FROM generation_tasks WHERE id=ANY($1::uuid[])',[[current.id,old.id]]))!.rows;
      assert.equal(states.find(r=>r.id===current.id)!.status,'running');
      assert.equal(states.find(r=>r.id===old.id)!.status,'failed');
      await query("UPDATE generation_tasks SET execution_heartbeat_at=now()-interval '3 minutes' WHERE id=$1",[current.id]);
      const result=await recoverInterruptedGenerations();assert.equal(result.recovered,1);
      const recovered=(await query('SELECT status,execution_token FROM generation_tasks WHERE id=$1',[current.id]))!.rows[0];
      assert.equal(recovered.status,'queued');assert.equal(recovered.execution_token,null);
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await dispose();
  }
});
