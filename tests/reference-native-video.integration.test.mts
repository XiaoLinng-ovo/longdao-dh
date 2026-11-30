import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { authorizeReferenceVideo, readReferenceVideoSnapshot, requireReferenceVideoPolicy } from '../apps/server/src/modules/reference-video-settings.ts';
import { referencePipelineSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import { getEnterpriseCapabilityConfig, ENTERPRISE_AI_ORIGIN } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import { getConfiguredAiProvider } from '../apps/server/src/infrastructure/ai-providers/configured-provider.ts';
import { collectWindowedUnderstanding } from '../apps/server/src/modules/reference-visual-runtime.ts';
import { planReferenceVisuals } from '../apps/server/src/infrastructure/reference-visual-policy.ts';
import { extractVideoFrames } from '../apps/server/src/infrastructure/video-frames.ts';

test('authorized native windows use frozen tenant selection and durable receipts without extra paid calls',{skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),otherOrg=randomUUID(),other=randomUUID(),admin=randomUUID(),reader=randomUUID(),sourceConfigId=randomUUID();
  let posts=0,mode='valid',beforeResponse:(()=>Promise<void>)|undefined;const bodies:any[]=[];
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    assert.equal(String(url),ENTERPRISE_AI_ORIGIN+'/v1/chat/completions','no other network is allowed');
    posts++;const body=JSON.parse(String(init?.body));bodies.push(body);
    const content=body.messages[1].content;
    assert.equal(content.filter((part:any)=>part.type==='video_url').length,1);
    assert.equal(content.find((part:any)=>part.type==='video_url').fps,2);
    assert.equal(body.model,'explicit-native-fixture');
    const descriptor=content.filter((part:any)=>part.type==='text'&&part.text.startsWith('{')).map((part:any)=>JSON.parse(part.text)).find((part:any)=>part.referenceVideoClip)?.referenceVideoClip;
    assert.ok(descriptor);
    await beforeResponse?.();
    const structured=mode==='invalid'?{}:{scene:'Fixture observed scene',creativeMethod:{hookPattern:'Detail',pacing:'Natural',demonstration:'Inspect',conversion:'Learn'},
      shots:[{visual:'Fixture cup',sourceStartSeconds:descriptor.startSeconds,sourceEndSeconds:descriptor.endSeconds,
        visualObservations:Object.fromEntries(['camera','action','performance','observedSubtitle'].map(key=>[key,{status:'uncertain',description:'Fixture only, not a semantic assertion',evidenceTimestamps:[]}]))}]};
    return new Response(JSON.stringify({id:'video-semantics-request-'+posts,usage:{prompt_tokens:120,completion_tokens:30,total_tokens:150},
      choices:mode==='503'?[]:[{message:{content:JSON.stringify(structured)}}]}),{status:mode==='503'?503:200,headers:{'content-type':'application/json'}});
  });
  const authorize=(expectedRevision:number,enabled=true,extra:Partial<Parameters<typeof authorizeReferenceVideo>[0]>={})=>authorizeReferenceVideo({
    workspaceId:workspace,actorId:admin,sourceConfigId,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,expectedRevision,
    compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString(),enabled,...extra});
  try{
    for(const id of [org,otherOrg])await query("INSERT INTO organizations(id,name) VALUES($1,'Video fixture')",[id]);
    for(const [id,organization]of [[workspace,org],[sibling,org],[other,otherOrg]])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Video fixture')",[id,organization]);
    for(const id of [admin,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Video fixture')",[id,id+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator')",[admin,workspace,reader]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Video fixture','explicit-native-fixture',$3::jsonb)",[sourceConfigId,org,JSON.stringify(encryptSecret('mock-only-key'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_analysis',$2)",[org,sourceConfigId]);
    for(const id of [workspace,sibling,other])await query('INSERT INTO reference_analysis_rollouts(workspace_id,enabled,percentage) VALUES($1,true,100)',[id]);
    await t.test('migration is empty and rollout alone never enables native media',async()=>{
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_video_semantic_settings'))!.rows[0].n,0);
      assert.equal(await readReferenceVideoSnapshot(workspace),null);
      assert.equal((await referencePipelineSnapshot(workspace,'fixture')).referenceNativeVideoVersion,undefined);
      assert.equal(posts,0);
    });
    await t.test('only an active actual administrator can enroll the exact enterprise binding',async()=>{
      await assert.rejects(authorize(0,true,{actorId:reader}),{code:'REFERENCE_VIDEO_ADMIN_REQUIRED'});
      await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1 AND workspace_id=$2",[reader,workspace]);
      await assert.rejects(authorize(0,true,{actorId:reader}),{code:'REFERENCE_VIDEO_ADMIN_REQUIRED'});
      await assert.rejects(authorize(0,true,{workspaceId:other}),{code:'REFERENCE_VIDEO_ADMIN_REQUIRED'});
      await assert.rejects(authorize(0,true,{sourceRevision:2}),{code:'REFERENCE_VIDEO_SOURCE_CHANGED'});
      await authorize(0);
      await assert.rejects(authorize(0),{code:'REFERENCE_VIDEO_SETTING_CHANGED'});
      await query("UPDATE users SET lifecycle_status='closure_pending' WHERE id=$1",[admin]);
      await assert.rejects(authorize(1),{code:'REFERENCE_VIDEO_ADMIN_REQUIRED'});
      await query("UPDATE users SET lifecycle_status='active' WHERE id=$1",[admin]);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE action='fission.reference-video.authorize'"))!.rows[0].n,1);
    });
    const policy=(await readReferenceVideoSnapshot(workspace))!;
    await t.test('snapshots are workspace scoped, survive JSONB ordering and reject changed revisions',async()=>{
      assert.deepEqual((await referencePipelineSnapshot(workspace,'new')).referenceVideoSemanticPolicy,policy);
      for(const id of [sibling,other])assert.equal((await referencePipelineSnapshot(id,'new')).referenceNativeVideoVersion,undefined);
      const config=(await getEnterpriseCapabilityConfig(workspace,'video_analysis'))!;
      const reordered=Object.fromEntries(Object.entries(policy).reverse());
      assert.deepEqual(await requireReferenceVideoPolicy(workspace,reordered,config),reordered);
      await assert.rejects(requireReferenceVideoPolicy(sibling,policy,config),{code:'REFERENCE_VIDEO_AUTHORIZATION_CHANGED'});
      await query('UPDATE enterprise_ai_configs SET runtime_revision=2 WHERE id=$1',[sourceConfigId]);
      assert.equal(await readReferenceVideoSnapshot(workspace),null);
      await assert.rejects(referencePipelineSnapshot(workspace,'changed-source'),{code:'REFERENCE_VIDEO_AUTHORIZATION_UNAVAILABLE'});
      await assert.rejects(getConfiguredAiProvider(workspace,'video_analysis',undefined,policy),{code:'REFERENCE_VIDEO_AUTHORIZATION_CHANGED'});
      await query('UPDATE enterprise_ai_configs SET runtime_revision=1 WHERE id=$1',[sourceConfigId]);
    });
    const fixture=spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x96:rate=8:duration=2','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,maxBuffer:1024*1024});
    assert.equal(fixture.status,0,fixture.stderr?.toString());
    const make=async()=>{
      const id=randomUUID(),token=randomUUID(),parameters={analysisPipelineVersion:3,referenceModelJournalVersion:1,referenceNativeVideoVersion:1,referenceVideoSemanticPolicy:policy};
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters) VALUES($1,$2,'frame-analysis','running',$3,$4,$5::jsonb)",[id,workspace,randomUUID(),token,JSON.stringify(parameters)]);
      const configured=(await getConfiguredAiProvider(workspace,'video_analysis',undefined,policy))!;
      const input={generation:{workspaceId:workspace,taskId:id,taskType:'frame-analysis',provider:'openai-compatible',model:configured.model,inputReferences:{},parameters},
        evidence:{durationSeconds:2},sourceBytes:fixture.stdout,frames:planReferenceVisuals(2).flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/png;base64,fixture'}))),
        provider:configured.provider,configurationFingerprint:configured.cacheFingerprint};
      return {id,token,input,run:()=>withGenerationExecution(token,()=>collectWindowedUnderstanding(input))};
    };
    await t.test('actual adapter reaches window runtime, raw receipt and cached replay with no media stored in the database',async()=>{
      const task=await make(),before=posts,first=await task.run(),second=await task.run();
      assert.deepEqual(second,first);assert.equal(posts-before,1);
      const output=first.outputReferences!.structured as any;
      assert.equal(output.visualCoverage.nativeVideoSupplied,true);assert.equal(output.visualCoverage.continuousMotionObserved,false);
      assert.equal(output.visualCoverage.videoSemantics.windows[0].startSeconds,0);assert.equal(output.visualCoverage.videoSemantics.windows[0].endSeconds,2);
      assert.equal(output.visualCoverage.videoSemantics.audioIncluded,false);
      const row=(await query('SELECT status,result,cost_amount FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0];
      assert.equal(row.status,'succeeded');assert.equal(row.result.metadata.usageObservation.totalTokens,150);assert.equal(row.cost_amount,null);
      const stored=JSON.stringify((await query('SELECT result FROM reference_analysis_chunks WHERE workspace_id=$1',[workspace]))!.rows);
      assert.ok(!stored.includes('data:video/'));assert.ok(!stored.includes('mock-only-key'));
      await withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},async()=>assert.rejects(task.run(),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'}));
      assert.equal(posts-before,1);
    });
    await t.test('concurrent native-window execution never submits the same task twice',async()=>{
      const task=await make(),before=posts;
      let release!:()=>void,arrive!:()=>void;
      const blocked=new Promise<void>(resolve=>{release=resolve;}),arrived=new Promise<void>(resolve=>{arrive=resolve;});
      beforeResponse=async()=>{arrive();await blocked;};
      const first=task.run();
      try{
        await Promise.race([arrived,first.then(()=>{throw new Error('fixture request did not block');})]);
        await assert.rejects(task.run(),error=>error instanceof HttpError&&/RUNNING|UNKNOWN|LEASE/.test(error.code));
        assert.equal(posts-before,1);release();await first;
        assert.equal((await query('SELECT count(*)::int AS n FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0].n,1);
        const replay=await task.run();assert.equal(replay.status,'succeeded');assert.equal(posts-before,1);
      }finally{beforeResponse=undefined;release();await first.catch(()=>{});}
    });
    await t.test('execution replacement during a native POST discards the late result and never resubmits',async()=>{
      const task=await make(),before=posts,nextToken=randomUUID();
      let release!:()=>void,arrive!:()=>void;
      const blocked=new Promise<void>(resolve=>{release=resolve;}),arrived=new Promise<void>(resolve=>{arrive=resolve;});
      beforeResponse=async()=>{arrive();await blocked;};
      const first=task.run(),rejected=assert.rejects(first,{code:'GENERATION_EXECUTION_REPLACED'});
      try{
        await Promise.race([arrived,first.then(()=>{throw new Error('fixture request did not block');})]);
        await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,nextToken]);
        release();await rejected;assert.equal(posts-before,1);
        beforeResponse=undefined;
        for(let retry=0;retry<2;retry++)await assert.rejects(withGenerationExecution(nextToken,()=>collectWindowedUnderstanding(task.input)),error=>error instanceof HttpError&&/UNKNOWN/.test(error.code));
        assert.equal(posts-before,1);
        const rows=(await query('SELECT status,result FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows;
        assert.equal(rows.length,1);assert.equal(rows[0].result,null);
        assert.ok(['running','unknown-execution'].includes(rows[0].status));
        const chunk=(await query('SELECT ch.status,ch.result FROM reference_analysis_chunks ch JOIN reference_analysis_runs r ON r.id=ch.run_id WHERE r.task_id=$1',[task.id]))!.rows[0];
        assert.equal(chunk.status,'unknown-execution');assert.equal(chunk.result,null);
      }finally{beforeResponse=undefined;release();await rejected;}
    });
    await t.test('task access revoked after native dispatch refuses late publication and never repeats the request',async()=>{
      const task=await make(),before=posts;let revoked=false;
      beforeResponse=async()=>{revoked=true;};
      try{
        await withTaskAccess(async()=>{if(revoked)throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},async()=>{
          await assert.rejects(task.run(),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
        });
        assert.equal(posts-before,1);
        const receipt=(await query('SELECT status,result FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0];
        assert.equal(receipt.status,'running');assert.equal(receipt.result,null);
        beforeResponse=undefined;revoked=false;
        await assert.rejects(task.run(),{code:'ANALYSIS_EXECUTION_UNKNOWN'});
        assert.equal(posts-before,1);
      }finally{beforeResponse=undefined;}
    });
    await t.test('semantically invalid success reuses the paid raw receipt and never adds another request',async()=>{
      mode='invalid';const task=await make(),before=posts;
      for(let attempt=0;attempt<3;attempt++)await assert.rejects(task.run(),{code:'REFERENCE_WINDOW_INSUFFICIENT'});
      assert.equal(posts-before,1);mode='valid';
    });
    await t.test('full production sampling/motion/observation policies retain real anchor contracts with native video',async()=>{
      const task=await make(),decoded=await extractVideoFrames(fixture.stdout,true,true,2,true),before=posts;
      Object.assign(task.input.generation.parameters,{referenceSamplingVersion:2,referenceMotionVersion:1,referenceObservationVersion:1});
      Object.assign(task.input.evidence,{durationSeconds:decoded.durationSeconds,sceneSurvey:decoded.sceneSurvey,motionSurvey:decoded.motionSurvey,...(decoded.frameSampling?{frameSampling:decoded.frameSampling}:{})});
      task.input.frames=decoded.frames.map(frame=>({timestampSeconds:frame.timestampSeconds,dataUrl:'data:image/jpeg;base64,'+frame.buffer.toString('base64')}));
      const first=await task.run(),second=await task.run();assert.deepEqual(second,first);assert.equal(posts-before,1);
      const output=first.outputReferences!.structured as any;
      assert.equal(output.visualCoverage.version,3);assert.equal(output.visualCoverage.observationVersion,1);
      assert.equal(output.visualObservationEvidence.frames.length,decoded.frames.length);assert.equal(output.visualCoverage.nativeVideoSupplied,true);
    });
    await t.test('600-second native windows cover the last interval and replay all 20 receipts without new POSTs',async()=>{
      const long=spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:size=48x32:rate=1:duration=600','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,maxBuffer:1024*1024});
      assert.equal(long.status,0,long.stderr?.toString());
      const task=await make(),before=posts;task.input.sourceBytes=long.stdout;task.input.evidence.durationSeconds=600;
      task.input.frames=planReferenceVisuals(600).flatMap(w=>w.timestamps.map(timestampSeconds=>({timestampSeconds,dataUrl:'data:image/png;base64,fixture'})));
      const first=await task.run(),second=await task.run();assert.deepEqual(second,first);assert.equal(posts-before,20);
      const output=first.outputReferences!.structured as any,windows=output.visualCoverage.videoSemantics.windows;
      assert.equal(windows.length,20);assert.equal(windows[0].startSeconds,0);assert.equal(windows.at(-1).startSeconds,570);assert.equal(windows.at(-1).endSeconds,600);
      assert.ok(windows.every((window:any,index:number)=>window.startSeconds===index*30&&window.endSeconds===(index+1)*30));
      assert.ok(!JSON.stringify(output).includes('data:video/'));
    });
    await t.test('ambiguous 503 blocks both chunk recovery and changed generation input',async()=>{
      mode='503';const task=await make(),before=posts;
      await assert.rejects(task.run(),{code:'REFERENCE_MODEL_EXECUTION_UNKNOWN'});
      for(let attempt=0;attempt<2;attempt++)await assert.rejects(task.run(),error=>!!error&&typeof error==='object'&&'code'in error&&String(error.code).includes('UNKNOWN'));
      assert.equal(posts-before,1);
      assert.equal((await query('SELECT status FROM reference_model_requests WHERE task_id=$1',[task.id]))!.rows[0].status,'unknown-execution');
      assert.equal((await query('SELECT status FROM reference_analysis_chunks WHERE workspace_id=$1 AND run_id IN (SELECT id FROM reference_analysis_runs WHERE task_id=$2)',[workspace,task.id]))!.rows[0].status,'unknown-execution');
      mode='valid';
    });
    await t.test('revocation, suspension and expiry prevent any subsequent POST without mutating old snapshots',async()=>{
      const old=JSON.stringify(policy),provider=(await getConfiguredAiProvider(workspace,'video_analysis',undefined,policy))!;
      await authorize(1,false);assert.equal(await readReferenceVideoSnapshot(workspace),null);
      assert.equal((await referencePipelineSnapshot(workspace,'after-disabled')).referenceNativeVideoVersion,undefined);
      const before=posts;await assert.rejects(provider.provider.generate({workspaceId:workspace,taskId:randomUUID(),taskType:'frame-analysis',provider:'openai-compatible',model:provider.model,inputReferences:{},parameters:{referenceModelRequestJournalVersion:1,userPrompt:'fixture'}}),{code:'REFERENCE_VIDEO_AUTHORIZATION_CHANGED'});
      assert.equal(posts,before);assert.equal(JSON.stringify(policy),old);
      await authorize(2);await query("UPDATE organizations SET status='suspended' WHERE id=$1",[org]);
      assert.equal(await readReferenceVideoSnapshot(workspace),null);
      await query("UPDATE organizations SET status='active' WHERE id=$1",[org]);
      await authorize(3,false,{validUntil:new Date(Date.now()-1000).toISOString()});
      assert.equal(await readReferenceVideoSnapshot(workspace),null);
      await authorize(4);await query("UPDATE reference_video_semantic_settings SET valid_until=now()-interval '1 second',revision=revision+1 WHERE workspace_id=$1",[workspace]);
      assert.equal(await readReferenceVideoSnapshot(workspace),null,'enabled but expired authority is not usable');
      await assert.rejects(referencePipelineSnapshot(workspace,'expired'),{code:'REFERENCE_VIDEO_AUTHORIZATION_UNAVAILABLE'});
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{await dispose();}
});
