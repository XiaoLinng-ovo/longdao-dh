import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { readOutputCandidate,storeOutputCandidate,claimOutputReview,finishOutputReview,releaseUnsubmittedOutputReview,copyOutputCandidates } from '../apps/server/src/modules/output-candidate-repository.ts';
import { reviewOutputCandidate } from '../apps/server/src/modules/output-quality-service.ts';
import { publicAssetDeliverySql } from '../apps/server/src/modules/output-delivery-policy.ts';
import { saveQualityReport } from '../apps/server/src/modules/generation-quality-reports.ts';
import { expireRedundantOutputCandidates } from '../apps/server/src/modules/output-candidate-retention.ts';
import { buildApp } from '../apps/server/src/app.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import type { OriginalRendered } from '../apps/server/src/infrastructure/original-renderer.ts';
import { observeChatUsage } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';
import { captureQualityResilience } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { captureOutputRecoveryPolicy } from '../apps/server/src/infrastructure/output-recovery-policy.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget } from '../apps/server/src/modules/fission-spend-commitments.ts';

test('candidate quarantine, fenced review journal and content delivery receipts', {skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),storage=getObjectStorage(),objects=new Map<string,Buffer>();
  const saved={putObject:storage.putObject,readObject:storage.readObject,inspectObject:storage.inspectObject,deleteObject:storage.deleteObject};
  storage.putObject=async input=>{objects.set(input.objectKey,Buffer.from(input.body));return {bucket:'fixture',objectKey:input.objectKey,byteSize:input.body.length};};
  storage.readObject=async(_bucket,key)=>{const bytes=objects.get(key);if(!bytes)throw new Error('Missing fixture object');return bytes;};
  storage.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length,mimeType:'video/mp4'}:null;
  storage.deleteObject=async(_bucket,key)=>objects.delete(key);
  const org=randomUUID(),workspace=randomUUID(),other=randomUUID(),user=randomUUID(),app=buildApp();app.log.level='silent';
  const ffmpeg=(black=false)=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',black?'color=c=black:s=160x90:r=24:d=5':'testsrc2=s=160x90:r=24:d=5',
    '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:30000,maxBuffer:2*1024*1024});
  const bytes=ffmpeg();
  const media=(buffer=bytes)=>({buffer,mimeType:'video/mp4',byteSize:buffer.length,width:160,height:90,durationSeconds:5,subtitleTiming:'not-applicable',voice:'',speechModel:'',
    timeline:[{index:1,frameTiming:{startFrame:0,endFrame:120},durationSeconds:5,voiceover:'',subtitle:'',visual:'Fixture product'}],assemblyIntegrity:{},audioIntegrity:{}} as OriginalRendered);
  const makeTask=async(maxCalls=1,resilient=false)=>{const id=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,input_snapshot,execution_token,created_by) VALUES($1,$2,'product-video','running',$3,'{\"outputQualityPolicyVersion\":1}'::jsonb,$4::jsonb,$5,$6)",
    [id,workspace,randomUUID(),JSON.stringify({outputQualityPolicy:{version:1,maxReviewCalls:maxCalls,maxAutomaticVideoRegenerations:0,...(resilient?captureQualityResilience([{shots:[{index:1}]}],1):{})}}),token,user]);return{id,token};};
  const code=(expected:string)=>(error:unknown)=>error instanceof HttpError&&error.code===expected;
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Output QC fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[user,user+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,workspace]);
    const session=await createSession(user,workspace);
    const assetRoute=(id:string,suffix='content')=>app.inject({method:'GET',url:'/api/v1/assets/'+id+'/'+suffix,headers:{authorization:'Bearer '+session.token}});
    await t.test('candidate is immutable, workspace scoped and unavailable through generic delivery even if flags disappear',async()=>{
      const task=await makeTask();
      const first=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',media()));
      const size=objects.size;
      const reused=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',media()));
      assert.equal(first.candidate.id,reused.candidate.id);assert.equal(objects.size,size);
      assert.equal(await readOutputCandidate(other,task.id,1,'binding'),null);
      await assert.rejects(()=>readOutputCandidate(workspace,task.id,1,'changed'),code('OUTPUT_CANDIDATE_BINDING_CHANGED'));
      await query("UPDATE assets SET metadata='{}'::jsonb WHERE id=$1",[first.candidate.assetId]);
      assert.equal((await assetRoute(first.candidate.assetId)).statusCode,404);
      assert.equal((await assetRoute(first.candidate.assetId,'download-url')).statusCode,404);
      const key=(await query('SELECT object_key FROM assets WHERE id=$1',[first.candidate.assetId]))!.rows[0].object_key;
      objects.set(key,Buffer.from('corrupted'));
      await assert.rejects(()=>readOutputCandidate(workspace,task.id,1,'binding'),code('OUTPUT_CANDIDATE_CORRUPTED'));
    });
    await t.test('admin private previews are workspace scoped, audited and never a quality or delivery override',async()=>{
      const task=await makeTask(),stored=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'admin-preview',media()));
      const admin=randomUUID();await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Admin fixture')",[admin,admin+'@fixture.invalid']);
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[admin]);
      for(const id of [workspace,other])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[admin,id]);
      const token=(await createSession(admin,workspace)).token,otherToken=(await createSession(admin,other)).token;
      const root='/api/v1/fission-pipeline/output-candidates',path=root+'/'+stored.candidate.id+'/preview';
      const preview=(auth=token,extra={})=>app.inject({method:'POST',url:path,headers:{authorization:'Bearer '+auth,...extra},payload:{purpose:'quality-diagnosis'}});
      assert.equal((await preview(session.token)).statusCode,403);assert.equal((await preview(otherToken)).statusCode,404);
      assert.equal((await preview(token,{'x-expected-workspace-id':other})).statusCode,409);
      const listing=await app.inject({method:'GET',url:root+'?page=1&pageSize=10',headers:{authorization:'Bearer '+token}});assert.equal(listing.statusCode,200,listing.body);
      const page=listing.json().data;assert.ok(page.items.some((item:any)=>item.id===stored.candidate.id));
      assert.doesNotMatch(listing.body,/media_sha256|object_key|bucket|admin-preview/);
      const empty=(await app.inject({method:'GET',url:root+'?page=100&pageSize=10',headers:{authorization:'Bearer '+token}})).json().data;
      assert.equal(empty.items.length,0);assert.equal(empty.total,page.total);
      const response=await preview();assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.rawPayload,bytes);assert.match(response.headers['cache-control']!,/no-store/);
      const binaryReplay=await preview(token,{'idempotency-key':'private-preview-fixture'});assert.equal(binaryReplay.statusCode,200);assert.deepEqual(binaryReplay.rawPayload,bytes);
      assert.equal((await query("SELECT 1 FROM idempotency_records WHERE idempotency_key='private-preview-fixture'"))!.rowCount,0);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE action='output.candidate.preview' AND resource_id=$1 AND actor_user_id=$2",[stored.candidate.id,admin]))!.rows[0].n,2);
      assert.equal((await assetRoute(stored.candidate.assetId)).statusCode,404);
      const state=(await query('SELECT decision,published_asset_id FROM generation_output_candidates WHERE id=$1',[stored.candidate.id]))!.rows[0];assert.deepEqual(state,{decision:'not-assessed',published_asset_id:null});
      const read=storage.readObject;
      storage.readObject=async(bucket,key,...rest)=>{const result=await read(bucket,key,...rest);await query("UPDATE memberships SET status='disabled' WHERE user_id=$1 AND workspace_id=$2",[admin,workspace]);return result;};
      try{assert.equal((await preview(token,{'idempotency-key':'private-preview-fixture'})).statusCode,403);}finally{storage.readObject=read;await query("UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2",[admin,workspace]);}
      const key=(await query('SELECT object_key FROM assets WHERE id=$1',[stored.candidate.assetId]))!.rows[0].object_key;objects.set(key,Buffer.from('corrupt'));
      assert.equal((await preview()).statusCode,409);assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE action='output.candidate.preview' AND resource_id=$1",[stored.candidate.id]))!.rows[0].n,2);
    });
    await t.test('execution replacement commits unknown state and prevents duplicate review requests',async()=>{
      const task=await makeTask(),candidate=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',media()));
      const claim=await withGenerationExecution(task.token,()=>claimOutputReview(workspace,task.id,candidate.candidate.id,0,'review'));
      const next=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,next]);
      await assert.rejects(()=>withGenerationExecution(next,()=>claimOutputReview(workspace,task.id,candidate.candidate.id,0,'review')),code('OUTPUT_REVIEW_EXECUTION_UNKNOWN'));
      assert.equal((await query('SELECT status FROM generation_output_reviews WHERE id=$1',[claim.id]))!.rows[0].status,'unknown-execution');
      await assert.rejects(()=>withGenerationExecution(task.token,()=>finishOutputReview({workspaceId:workspace,taskId:task.id,id:claim.id,status:'succeeded',result:{}})),code('GENERATION_EXECUTION_REPLACED'));
      await assert.rejects(()=>withGenerationExecution(next,()=>claimOutputReview(workspace,task.id,candidate.candidate.id,0,'review')),code('OUTPUT_REVIEW_EXECUTION_UNKNOWN'));
    });
    await t.test('task budget spans all variants; successful review reuses and unsubmitted work can be released',async()=>{
      const task=await makeTask(),first=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'one',media())),second=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,2,'two',media()));
      const run=<T>(fn:()=>Promise<T>)=>withGenerationExecution(task.token,fn);
      let claim=await run(()=>claimOutputReview(workspace,task.id,first.candidate.id,0,'review'));
      await run(()=>releaseUnsubmittedOutputReview(workspace,task.id,claim.id));
      claim=await run(()=>claimOutputReview(workspace,task.id,first.candidate.id,0,'review'));
      await run(()=>finishOutputReview({workspaceId:workspace,taskId:task.id,id:claim.id,status:'succeeded',result:{version:1},cost:.01,currency:'USD'}));
      assert.equal((await run(()=>claimOutputReview(workspace,task.id,first.candidate.id,0,'review'))).reused,true);
      await assert.rejects(()=>run(()=>claimOutputReview(workspace,task.id,second.candidate.id,0,'review')),code('OUTPUT_REVIEW_BUDGET_EXHAUSTED'));
      await assert.rejects(()=>run(()=>claimOutputReview(other,task.id,first.candidate.id,0,'review')),code('GENERATION_EXECUTION_REPLACED'));
    });
    await t.test('revoked actor and storage failure leave neither candidate rows nor orphan objects',async()=>{
      const task=await makeTask(),before=objects.size;
      await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'ACCESS_REVOKED');},()=>withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',media()))),code('ACCESS_REVOKED'));
      const inspect=storage.inspectObject;storage.inspectObject=async()=>null;
      try{await assert.rejects(()=>withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',media())),code('OUTPUT_CANDIDATE_WRITE_INCOMPLETE'));}finally{storage.inspectObject=inspect;}
      assert.equal(objects.size,before);assert.equal((await query('SELECT 1 FROM generation_output_candidates WHERE task_id=$1',[task.id]))!.rowCount,0);
    });
    await t.test('new retry task inherits paid candidates and successful or unknown reviews without duplicating recorded charges',async()=>{
      const prior=await makeTask(2),next=await makeTask(2);
      const candidate=await withGenerationExecution(prior.token,()=>storeOutputCandidate(workspace,prior.id,1,'binding',media()));
      const success=await withGenerationExecution(prior.token,()=>claimOutputReview(workspace,prior.id,candidate.candidate.id,0,'review-0'));
      await withGenerationExecution(prior.token,()=>finishOutputReview({workspaceId:workspace,taskId:prior.id,id:success.id,status:'succeeded',result:{fixture:true},cost:.1,currency:'USD',usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')}));
      const unknown=await withGenerationExecution(prior.token,()=>claimOutputReview(workspace,prior.id,candidate.candidate.id,1,'review-1'));
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[prior.id]);await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[next.id]);
      await withTransaction(client=>copyOutputCandidates(client,workspace,prior.id,next.id));
      const copied=(await readOutputCandidate(workspace,next.id,1,'binding'))!;assert.equal(copied.candidate.assetId,candidate.candidate.assetId);
      const reviews=(await query('SELECT * FROM generation_output_reviews WHERE candidate_id=$1 ORDER BY group_index',[copied.candidate.id]))!.rows;
      assert.equal(reviews.length,2);assert.equal(reviews[0].source_review_id,success.id);assert.equal(reviews[0].cost_amount,null);
      assert.equal(reviews[0].provider_usage.totalTokens,20);assert.equal(reviews[1].provider_usage,null,'legacy absent observations stay unknown');
      assert.equal(reviews[1].source_review_id,unknown.id);assert.equal(reviews[1].status,'unknown-execution');
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[next.id]);
      assert.equal((await withGenerationExecution(next.token,()=>claimOutputReview(workspace,next.id,copied.candidate.id,0,'review-0'))).reused,true);
      await assert.rejects(()=>withGenerationExecution(next.token,()=>claimOutputReview(workspace,next.id,copied.candidate.id,1,'review-1')),code('OUTPUT_REVIEW_EXECUTION_UNKNOWN'));
    });
    const reviewFixture=async(mode:'pass'|'fail'|'unknown'|'retryable'|'black'|'native-unverified'|'pace-uncertain'|'camera-uncertain'|'productIdentity-uncertain',resilient=false,recovery?:'pass'|'unknown'|'uncertain')=>{
      const task=await makeTask(1,resilient),rendered=media(mode==='black'?ffmpeg(true):bytes);
      if(recovery)await query("UPDATE generation_tasks SET input_snapshot=jsonb_set(input_snapshot,'{outputQualityPolicy,outputRecoveryPolicy}',$2::jsonb) WHERE id=$1",[task.id,JSON.stringify(captureOutputRecoveryPolicy(1))]);
      if(mode==='native-unverified'){rendered.audioSource='model-native';rendered.nativeScriptValidation='warning';}
      const candidate=await withGenerationExecution(task.token,()=>storeOutputCandidate(workspace,task.id,1,'binding',rendered));let calls=0;
      const reviewer={model:'fixture',configName:'fixture',cacheFingerprint:'fixture-fingerprint',provider:{name:'mock',capabilities:{taskTypes:[]},generate:async(input:any)=>{
        calls++;if(mode==='unknown'||mode==='retryable')return {status:'failed' as const,metadata:{errorCode:mode==='unknown'?'AI_PROVIDER_NETWORK_ERROR':'AI_PROVIDER_RETRYABLE_ERROR',usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')},providerRequestId:'fixture-failed-review-123'};
        if(calls>1&&recovery==='unknown')return {status:'failed' as const,metadata:{errorCode:'AI_PROVIDER_NETWORK_ERROR'},providerRequestId:'fixture-supplement-unknown'};
        const frames=input.parameters.visualFrames.filter((frame:any)=>frame.kind==='output');
        const checks=Object.fromEntries(['productIdentity','action','camera','geometry','captions','pace'].map(dimension=>[dimension,{status:mode==='fail'&&dimension==='productIdentity'?'failed':mode===dimension+'-uncertain'&&!(calls>1&&recovery==='pass')?'uncertain':'passed',reason:'Mock-only evidence',evidenceFrameIds:frames.map((frame:any)=>frame.id)}]));
        return {status:'succeeded' as const,outputReferences:{structured:{version:1,shots:[{shotIndex:1,checks}]}},providerRequestId:'fixture-review-123',costAmountNumber:.02,costCurrency:'USD',metadata:{usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')}};
      }}};
      const input={workspaceId:workspace,taskId:task.id,candidateId:candidate.candidate.id,binding:'binding',media:rendered,reviewer,brief:{name:'Fixture',appearance:'Cup',facts:[],prohibitedClaims:'',imageAssetIds:[]},images:[{bytes:Buffer.from('fixture'),mimeType:'image/png'}],voiceExpected:mode==='native-unverified',onProgress:async()=>{},onStage:async()=>{}};
      return{task,candidate,rendered,input,calls:()=>calls,run:()=>withGenerationExecution(task.token,()=>reviewOutputCandidate(input))};
    };
    await t.test('bounded product evidence resolves uncertainty, reuses paid supplemental receipts and never expands legacy allowance',async()=>{
      const admin=randomUUID();await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Recovery fixture')",[admin,admin+'@fixture.invalid']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
      const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'10',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:'a'.repeat(64),enabled:true});
      const enroll=async(fixture:Awaited<ReturnType<typeof reviewFixture>>)=>authorizeFissionTaskBudget({workspaceId:workspace,taskId:fixture.task.id,actorId:admin,accountId:account.id,limit:'1',evidenceSha256:'a'.repeat(64)});
      const legacy=await reviewFixture('productIdentity-uncertain',true);await enroll(legacy);
      await assert.rejects(legacy.run,code('OUTPUT_QUALITY_INSUFFICIENT'));assert.equal(legacy.calls(),1);
      const unbudgeted=await reviewFixture('productIdentity-uncertain',true,'pass');
      await assert.rejects(unbudgeted.run,code('OUTPUT_QUALITY_INSUFFICIENT'));assert.equal(unbudgeted.calls(),1);
      const fixture=await reviewFixture('productIdentity-uncertain',true,'pass');await enroll(fixture);
      const report=await fixture.run();assert.equal(report.decision,'qualified');assert.equal(fixture.calls(),2);
      assert.equal(report.contentReviews[0].shots[0].checks.productIdentity.status,'uncertain');
      assert.equal(report.effectiveContentReviews?.[0].shots[0].checks.productIdentity.status,'passed');
      assert.equal((await fixture.run()).decision,'qualified');assert.equal(fixture.calls(),2);
      const unknown=await reviewFixture('productIdentity-uncertain',true,'unknown');await enroll(unknown);
      await assert.rejects(unknown.run,code('OUTPUT_QUALITY_INSUFFICIENT'));
      await assert.rejects(unknown.run,code('OUTPUT_QUALITY_INSUFFICIENT'));assert.equal(unknown.calls(),2);
      assert.equal((await query('SELECT status FROM output_evidence_recovery_requests WHERE candidate_id=$1',[unknown.candidate.candidate.id]))!.rows[0].status,'unknown-execution');
      const motion=await reviewFixture('camera-uncertain',true,'pass');await enroll(motion);
      await assert.rejects(motion.run,code('OUTPUT_QUALITY_INSUFFICIENT'));assert.equal(motion.calls(),1,'stills never prove continuous camera motion');
    });
    await t.test('black frames and unverified required native voice are quarantined without a visual-model call',async()=>{
      for(const mode of ['black','native-unverified'] as const){const fixture=await reviewFixture(mode);await assert.rejects(fixture.run,code('OUTPUT_QUALITY_INSUFFICIENT'));assert.equal(fixture.calls(),0);assert.equal((await query('SELECT decision FROM generation_output_candidates WHERE id=$1',[fixture.candidate.candidate.id]))!.rows[0].decision,'insufficient');}
    });
    await t.test('dispatch pause keeps the candidate and frees only unsubmitted slots; cached review remains usable',async()=>{
      const fixture=await reviewFixture('pass',true);
      await query('INSERT INTO quality_resilience_dispatch_controls(workspace_id,paused,updated_by) VALUES($1,true,$2)',[workspace,user]);
      await assert.rejects(fixture.run,code('QUALITY_RESILIENCE_DISPATCH_PAUSED'));
      assert.equal(fixture.calls(),0);
      assert.equal((await query('SELECT 1 FROM generation_output_reviews WHERE candidate_id=$1',[fixture.candidate.candidate.id]))!.rowCount,0);
      assert.ok(await readOutputCandidate(workspace,fixture.task.id,1,'binding'));
      await query('UPDATE quality_resilience_dispatch_controls SET paused=false WHERE workspace_id=$1',[workspace]);
      assert.equal((await fixture.run()).decision,'qualified');
      await query('UPDATE quality_resilience_dispatch_controls SET paused=true WHERE workspace_id=$1',[workspace]);
      assert.equal((await fixture.run()).decision,'qualified');assert.equal(fixture.calls(),1);
      const legacy=await reviewFixture('pass');assert.equal((await legacy.run()).decision,'qualified');
      await query('DELETE FROM quality_resilience_dispatch_controls WHERE workspace_id=$1',[workspace]);
    });
    await t.test('frozen resilience delivers optional pace warnings with durable downloadable receipts, without replaying review charges',async()=>{
      const legacy=await reviewFixture('pace-uncertain');await assert.rejects(legacy.run,code('OUTPUT_QUALITY_INSUFFICIENT'));
      const fixture=await reviewFixture('pace-uncertain',true),report=await fixture.run();
      assert.equal(report.decision,'qualified-with-warnings');assert.equal(report.qualityDisposition,'qualified-with-warnings');
      assert.equal(report.qualityResilienceVersion,2);assert.equal(report.automaticRecoveryAvailable,false);
      assert.equal((report.issues[0] as any).risk,'W');assert.equal((report.issues[0] as any).status,'uncertain');
      // Rollout remains disabled; an existing job must use its frozen snapshot.
      assert.equal((await fixture.run()).decision,'qualified-with-warnings');assert.equal(fixture.calls(),1);
      const asset=randomUUID(),sha=createHash('sha256').update(bytes).digest('hex');
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture','resilient-final.mp4','video','video/mp4',$3,'ready',$4::jsonb)",[asset,workspace,bytes.length,JSON.stringify({mediaValidation:{status:'passed',checksum:sha}})]);
      await query('UPDATE generation_output_candidates SET published_asset_id=$2 WHERE id=$1',[fixture.candidate.candidate.id,asset]);
      assert.equal((await query('SELECT 1 FROM assets a WHERE a.id=$1 AND '+publicAssetDeliverySql(),[asset]))!.rowCount,1);
      const camera=await reviewFixture('camera-uncertain',true);await assert.rejects(camera.run,code('OUTPUT_QUALITY_INSUFFICIENT'));
      const identity=await reviewFixture('fail',true);await assert.rejects(identity.run,code('OUTPUT_QUALITY_INSUFFICIENT'));
      const unavailable=await reviewFixture('unknown',true);await assert.rejects(unavailable.run);await assert.rejects(unavailable.run);assert.equal(unavailable.calls(),1);
    });
    await t.test('resilience requires a valid frozen requirement hash and exact candidate shot coverage before any reviewer dispatch',async()=>{
      const damaged=await reviewFixture('pass',true);
      await query("UPDATE generation_tasks SET input_snapshot=jsonb_set(input_snapshot,'{outputQualityPolicy,qualityRequirementsSha256}',to_jsonb($2::text)) WHERE id=$1",[damaged.task.id,'0'.repeat(64)]);
      await assert.rejects(damaged.run,code('QUALITY_REQUIREMENTS_INVALID'));assert.equal(damaged.calls(),0);
      const wrongShots=await reviewFixture('pass',true);wrongShots.rendered.timeline[0].index=2;
      await assert.rejects(wrongShots.run,code('QUALITY_REQUIREMENTS_INVALID'));assert.equal(wrongShots.calls(),0);
    });
    await t.test('failed content or uncertain HTTP cannot deliver or trigger another review on retry',async()=>{
      for(const mode of ['fail','unknown','retryable'] as const){const fixture=await reviewFixture(mode);await assert.rejects(fixture.run);assert.equal(fixture.calls(),1);await assert.rejects(fixture.run);assert.equal(fixture.calls(),1);assert.equal((await query('SELECT 1 FROM generation_versions WHERE task_id=$1',[fixture.task.id]))!.rowCount,0);
        const row=(await query('SELECT status,provider_usage,provider_request_id FROM generation_output_reviews WHERE candidate_id=$1',[fixture.candidate.candidate.id]))!.rows[0];
        assert.equal(row.provider_usage.totalTokens,20);assert.equal(row.status,mode==='fail'?'succeeded':'unknown-execution');
        assert.equal(row.provider_request_id,mode==='fail'?'fixture-review-123':'fixture-failed-review-123');
      }
    });
    await t.test('candidate TTL only expires opt-in redundant delivered media, never uncertain or historical paid evidence',async()=>{
      const setup=async()=>{
        const fixture=await reviewFixture('pass');await fixture.run();
        const final=randomUUID();objects.set(final+'.mp4',bytes);await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready',$5::jsonb)",[final,workspace,final+'.mp4',bytes.length,JSON.stringify({mediaValidation:{status:'passed',checksum:createHash('sha256').update(bytes).digest('hex')}})]);
        await query("UPDATE generation_tasks SET status='succeeded',parameters=parameters||'{\"outputCandidateLifecycleVersion\":1}'::jsonb WHERE id=$1",[fixture.task.id]);
        await query("UPDATE generation_output_candidates SET created_at=now()-interval '31 days',published_asset_id=$2 WHERE id=$1",[fixture.candidate.candidate.id,final]);
        return {...fixture,final};
      };
      const due=await setup(),history=await setup(),unknown=await setup(),held=await setup(),queued=await setup(),damagedFinal=await setup(),missingFile=await setup(),corruptFile=await setup();
      objects.delete(missingFile.final+'.mp4');objects.set(corruptFile.final+'.mp4',Buffer.from('corrupt'));
      await query("UPDATE generation_tasks SET parameters=parameters-'outputCandidateLifecycleVersion' WHERE id=$1",[history.task.id]);
      await query("UPDATE generation_output_reviews SET status='unknown-execution' WHERE candidate_id=$1",[unknown.candidate.candidate.id]);
      await query('INSERT INTO assets(workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,source_asset_id) VALUES($1,\'fixture\',$2,\'video\',\'video/mp4\',100,\'ready\',$3)',[workspace,randomUUID()+'.mp4',held.candidate.candidate.assetId]);
      await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[queued.task.id]);
      await query("UPDATE assets SET metadata='{}'::jsonb WHERE id=$1",[damagedFinal.final]);
      const before=objects.size;assert.equal(await expireRedundantOutputCandidates(),1);assert.equal(objects.size,before,'sweep only queues cleanup, never directly deletes bytes');
      const expired=(await query('SELECT status,deleted_at,storage_object_id FROM assets WHERE id=$1',[due.candidate.candidate.assetId]))!.rows[0];assert.equal(expired.status,'deleted');assert.ok(expired.deleted_at);
      assert.equal((await query('SELECT 1 FROM resource_storage_cleanup WHERE storage_object_id=$1',[expired.storage_object_id]))!.rowCount,1);
      assert.equal((await query('SELECT 1 FROM generation_output_reviews WHERE candidate_id=$1',[due.candidate.candidate.id]))!.rowCount,1,'quality receipts retained');
      assert.equal((await query('SELECT 1 FROM assets a WHERE id=$1 AND '+publicAssetDeliverySql(),[due.final]))!.rowCount,1);
      assert.equal((await query('SELECT 1 FROM generation_output_candidates WHERE id=$1 AND private_media_expired_at IS NOT NULL',[due.candidate.candidate.id]))!.rowCount,1);
      for(const item of [history,unknown,held,queued,damagedFinal,missingFile,corruptFile])assert.equal((await query('SELECT status FROM assets WHERE id=$1',[item.candidate.candidate.assetId]))!.rows[0].status,'ready');
      assert.equal(await expireRedundantOutputCandidates(),0);await assert.rejects(()=>expireRedundantOutputCandidates(0));
    });
    await t.test('qualified publication requires durable report and exact media checksum, including when asset flags are stripped',async()=>{
      const fixture=await reviewFixture('pass'),report=await fixture.run();await fixture.run();assert.equal(fixture.calls(),1);assert.equal(report.decision,'qualified');
      assert.equal((await query('SELECT provider_usage FROM generation_output_reviews WHERE candidate_id=$1',[fixture.candidate.candidate.id]))!.rows[0].provider_usage.totalTokens,20);
      const asset=randomUUID(),sha=createHash('sha256').update(bytes).digest('hex');
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture','final.mp4','video','video/mp4',$3,'ready',$4::jsonb)",[asset,workspace,bytes.length,JSON.stringify({mediaValidation:{status:'passed',checksum:sha}})]);
      await query('UPDATE generation_output_candidates SET published_asset_id=$2 WHERE id=$1',[fixture.candidate.candidate.id,asset]);
      const delivered=async()=>Boolean((await query('SELECT 1 FROM assets a WHERE a.id=$1 AND '+publicAssetDeliverySql(),[asset]))!.rowCount);
      assert.equal(await delivered(),true);
      await query("UPDATE assets SET metadata='{}'::jsonb WHERE id=$1",[asset]);assert.equal(await delivered(),false);
      await query('UPDATE assets SET metadata=$2::jsonb WHERE id=$1',[asset,JSON.stringify({mediaValidation:{status:'passed',checksum:sha}})]);
      await withGenerationExecution(fixture.task.token,()=>saveQualityReport({workspaceId:workspace,taskId:fixture.task.id,stage:'output',policyVersion:1,subject:{candidateId:fixture.candidate.candidate.id,mediaSha256:sha,binding:'binding'},decision:'insufficient',report:{}}));
      assert.equal(await delivered(),false);
      // A new-policy task with a version asset but no candidate receipt is not a legacy exemption.
      const missing=randomUUID();await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','missing.mp4','video','video/mp4',100,'ready')",[missing,workspace]);
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,1,$3::uuid[])',[workspace,fixture.task.id,[missing]]);
      assert.equal((await query('SELECT 1 FROM assets a WHERE a.id=$1 AND '+publicAssetDeliverySql(),[missing]))!.rowCount,0);
      const legacy=randomUUID();await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','legacy.mp4','video','video/mp4',100,'ready')",[legacy,workspace]);
      assert.equal((await query('SELECT 1 FROM assets a WHERE a.id=$1 AND '+publicAssetDeliverySql(),[legacy]))!.rowCount,1);
    });
  }finally{await app.close();Object.assign(storage,saved);await dispose();}
});
