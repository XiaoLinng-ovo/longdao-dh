import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { originalShot } from '../apps/server/src/modules/original-shot-service.ts';
import { planOriginalShotRetry, applyOriginalShotRetry } from '../apps/server/src/modules/original-shot-retry.ts';
import { copyShotAttempts, startShotSubmission, shotRequestSnapshot } from '../apps/server/src/modules/original-shot-attempts.ts';
import { preflightOriginalShots } from '../apps/server/src/modules/original-shot-recovery.ts';
import { nativeAudioDirection, ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';

test('failed second shot gets a new paid attempt; first shot, request snapshot and full assembly survive', {skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const originalRedis=process.env.REDIS_URL;
  process.env.REDIS_URL='';
  const restore=await billingTestDatabase();
  const storage=getObjectStorage(),objects=new Map<string,Buffer>();
  t.mock.method(storage,'putObject',async input=>{objects.set(input.objectKey,Buffer.from(input.body));return {bucket:'mock',objectKey:input.objectKey};});
  t.mock.method(storage,'readObject',async(_bucket,key)=>{const b=objects.get(key);assert.ok(b,'mock reference/video must exist');return Buffer.from(b);});
  let creates=0,downloads=0;
  let secondStatus='failed';
  const submissions:Array<{id:string;prompt:unknown;reference:Buffer;idempotency:string}>=[];
  const clips=new Map<number,Buffer>();
  const mediaDir=mkdtempSync(join(tmpdir(),'shot-retry-mock-'));
  for(const seconds of [8,7]){
    const path=join(mediaDir,seconds+'.mp4');
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=red:s=64x96:r=24:d='+seconds,'-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration='+seconds,'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',path],{windowsHide:true,timeout:30000});
    clips.set(seconds,readFileSync(path));
  }
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(new URL(String(url)).origin,'https://ai.longdaoec.com','only mocked provider URLs are allowed');
    if(String(url).endsWith('/pricing'))return Response.json({...JSON.parse(options!.body as string),pricing_version:'mock-quote'});
    if(options?.method==='POST'){
      creates++;const f=options.body as FormData;const id='mock-job-'+creates;
      submissions.push({id,prompt:f.get('prompt'),reference:Buffer.from(await (f.get('input_reference') as File).arrayBuffer()),idempotency:(options.headers as Record<string,string>)['Idempotency-Key']});
      return Response.json(creates===2?{id,status:'failed',error:{code:'InternalError',message:'The API key status is not active.'}}:{id,status:'completed',seconds:creates===1?8:7});
    }
    if(String(url).endsWith('/content')){downloads++;return new Response(clips.get(String(url).includes('mock-job-1/')?8:7)!);}
    return Response.json({id:'mock-job-2',status:secondStatus,error:{code:'InternalError',message:'The API key status is not active.'}});
  });
  try{
    const org=randomUUID(),ws=randomUUID(),user=randomUUID(),task=randomUUID(),configId=randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Retry mock']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'Retry mock']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@verification.invalid','Retry mock']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[user,ws]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[user]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
    await query('INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,$4,$5::jsonb)',[configId,org,'Retry mock','seedance-2.0',JSON.stringify(encryptSecret('mock-only-key'))]);
    await query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) VALUES($1,1,$2,$3::jsonb)',[configId,'seedance-2.0',JSON.stringify(encryptSecret('mock-only-key'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)",[org,configId]);
    const brief={name:'Shirt',appearance:'Red shirt',facts:['Round collar'],prohibitedClaims:'',imageAssetIds:[]};
    const plan:OriginalPlan={title:'Saved plan',creativeConcept:'New shirt',adaptationNotes:'New scenes',publishCopy:'Shirt',shots:[8,7].map((durationSeconds,index)=>({index:index+1,durationSeconds,visual:'Red shirt on a table',videoPrompt:'Red shirt on a table',voiceover:'A round collar.',subtitle:'Saved caption.',sellingPoint:'Round collar',factIds:[1]}))};
    const parameters={renderMode:'ai-original',audioMode:'model-native',executionPolicy:ORIGINAL_EXECUTION_POLICY,transitionMode:'tail-reference',size:'720x1280',confirmedStoryboard:plan};
    await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,parameters,input_snapshot) VALUES($1,$2,$3,'batch-fission','running',$4,$5::jsonb,$6::jsonb)",[task,ws,user,randomUUID(),JSON.stringify(parameters),JSON.stringify({version:1,brief})]);
    const config={...await videoConfig(ws,parameters),nativeAudio:nativeAudioDirection(plan)};
    const reference=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=','base64');
    const generate=(shot:OriginalPlan['shots'][number])=>originalShot({workspaceId:ws,taskId:task,variantIndex:1,shot,brief,config,reference,onProgress:async()=>undefined});
    const render=()=>renderOriginalScenes({shots:plan.shots,size:'160x240',durationSeconds:15,nativeAudio:{model:config.model,executionPolicy:ORIGINAL_EXECUTION_POLICY},generate});
    await assert.rejects(render,{code:'VIDEO_PROVIDER_JOB_FAILED'});
    assert.equal(creates,2);assert.equal(downloads,1);
    await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task]);
    const before=(await query('SELECT id,shot_index,provider_job_id,asset_id FROM fission_original_shots WHERE task_id=$1 ORDER BY shot_index',[task]))!.rows;
    const retry=await withTransaction(c=>planOriginalShotRetry(c,ws,task));
    assert.equal(retry.reusableShots,1);assert.equal(retry.regenerateShots,1);assert.equal(retry.legacySnapshot,false);
    assert.equal(retry.localProcessingOnly,false);
    assert.equal(creates,2,'planning must not generate');
    const app=buildApp();app.log.level='silent';
    try{
      const token=(await createSession(user,ws)).token;
      const headers={authorization:'Bearer '+token};
      const route='/api/v1/generation-tasks/'+task;
      const standalone=await app.inject({method:'POST',url:route+'/retry-plan',headers});
      assert.equal(standalone.statusCode,200,standalone.body);
      assert.equal(standalone.json().data.regenerateShots,1);
      assert.doesNotMatch(standalone.body,/mock-only-key|request_snapshot|referenceAssetId/);
      const unconfirmed=await app.inject({method:'POST',url:route+'/retry',headers,payload:{}});
      assert.equal(unconfirmed.statusCode,409,unconfirmed.body);
      const foreign=randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[foreign,foreign+'@verification.invalid','Other user']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[foreign,ws]);
      const otherHeaders={authorization:'Bearer '+(await createSession(foreign,ws)).token};
      for(const suffix of ['/retry-plan','/shot-attempts']){
        const denied=await app.inject({method:suffix==='/retry-plan'?'POST':'GET',url:route+suffix,headers:otherHeaders});
        assert.equal(denied.statusCode,404,denied.body);
      }
      for(const status of ['queued','in_progress','completed']){
        secondStatus=status;
        const pending=await withTransaction(c=>planOriginalShotRetry(c,ws,task));
        assert.equal(pending.regenerateShots,0);
        assert.equal(status==='completed'?pending.downloadShots:pending.resumeShots,1);
        assert.equal(creates,2,'query/download plans never submit');
      }
      secondStatus='failed';
      const batch=randomUUID(),item=randomUUID(),source=randomUUID(),product=randomUUID();
      await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)',[product,ws,'Mock shirt',JSON.stringify({fissionProductBrief:{...brief,revision:'fixed'}})]);
      await query('INSERT INTO video_materials(id,workspace_id,product_id,title,asset_id) VALUES($1,$2,$3,$4,$5)',[source,ws,product,'Mock source',before[0].asset_id]);
      await query('INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key) VALUES($1,$2,$3,$4,$4)',[batch,ws,user,randomUUID()]);
      await query('INSERT INTO fission_batch_items(id,batch_id,workspace_id,source_video_id,product_id,position) VALUES($1,$2,$3,$4,$5,0)',[item,batch,ws,source,product]);
      await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision) VALUES($1,$2,$3,$4,'generate',1,1)",[task,batch,item,ws]);
      const call=(suffix:string,payload:unknown)=>app.inject({method:'POST',url:'/api/v1/fission-batches/'+batch+'/'+suffix,headers:{authorization:'Bearer '+token},payload});
      const response=await call('plan',{stage:'retry',itemIds:[item],requestKey:randomUUID()});
      assert.equal(response.statusCode,200,response.body);const plan=response.json().data;
      assert.equal(plan.specs[0].shotRetry.regenerateShots,1);assert.equal(creates,2);
      const commits=await Promise.all([call('commit',{operationId:plan.operationId}),call('commit',{operationId:plan.operationId})]);
      for(const commit of commits)assert.equal(commit.statusCode,200,commit.body);
      const repeat=await call('commit',{operationId:plan.operationId});assert.equal(repeat.statusCode,200,repeat.body);
      assert.equal((await query('SELECT retry_count FROM generation_tasks WHERE id=$1',[task]))!.rows[0].retry_count,1);
      assert.equal((await query('SELECT count(*) AS n FROM original_shot_attempts WHERE shot_id=$1',[before[1].id]))!.rows[0].n,'2');
    }finally{await app.close();}
    await assert.rejects(()=>withTransaction(c=>applyOriginalShotRetry(c,ws,task,retry)),{code:'VIDEO_RETRY_PLAN_CHANGED'});
    const check=await preflightOriginalShots({workspaceId:ws,taskId:task,plans:[plan],brief,config,nativeDirections:[config.nativeAudio]});
    assert.equal(check.reusableShots,1);
    const current=(await query('SELECT current_attempt_id FROM fission_original_shots WHERE task_id=$1 AND shot_index=2',[task]))!.rows[0];
    const snapshot=(await query('SELECT request_snapshot FROM original_shot_attempts WHERE id=$1',[current.current_attempt_id]))!.rows[0].request_snapshot;
    const storedReference=(await query('SELECT object_key FROM assets WHERE id=$1',[snapshot.referenceAssetId]))!.rows[0];
    const bytes=objects.get(storedReference.object_key)!;
    const snapshotInput={attemptId:current.current_attempt_id,workspaceId:ws,taskId:task,prompt:'must use saved prompt',reference:Buffer.alloc(1),seconds:7,config};
    await assert.rejects(()=>shotRequestSnapshot({...snapshotInput,config:{...config,size:'1280x720'}}),{code:'VIDEO_RETRY_SNAPSHOT_CHANGED'});
    objects.set(storedReference.object_key,Buffer.from('corrupted reference'));
    await assert.rejects(()=>shotRequestSnapshot(snapshotInput),{code:'VIDEO_RETRY_REFERENCE_CHANGED'});
    objects.set(storedReference.object_key,bytes);
    assert.equal(creates,2,'snapshot failures must never submit paid work');
    await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[task]);
    const result=await render();
    assert.ok(result.buffer.length>100);assert.equal(creates,3);assert.equal(downloads,2);
    assert.equal(submissions[1].prompt,submissions[2].prompt);assert.deepEqual(submissions[1].reference,submissions[2].reference);
    assert.notEqual(submissions[1].idempotency,submissions[2].idempotency);
    await assert.rejects(()=>startShotSubmission(current.current_attempt_id),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
    const after=(await query('SELECT id,shot_index,provider_job_id,asset_id FROM fission_original_shots WHERE task_id=$1 ORDER BY shot_index',[task]))!.rows;
    assert.deepEqual(after[0],before[0]);assert.equal(after[1].provider_job_id,'mock-job-3');assert.ok(after[1].asset_id);
    const history=(await query('SELECT attempt_number,status,provider_job_id FROM original_shot_attempts WHERE shot_id=$1 ORDER BY attempt_number',[before[1].id]))!.rows;
    assert.deepEqual(history.map(h=>[h.attempt_number,h.status,h.provider_job_id]),[[1,'failed','mock-job-2'],[2,'stored','mock-job-3']]);
    const other=randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by,parameters,input_snapshot) SELECT $1,workspace_id,task_type,'failed',$3,created_by,parameters,input_snapshot FROM generation_tasks WHERE id=$2",[other,task,randomUUID()]);
    await withTransaction(c=>copyShotAttempts(c,task,other));
    assert.equal((await query('SELECT count(*) AS n FROM original_shot_attempts a JOIN fission_original_shots s ON s.id=a.shot_id WHERE s.task_id=$1',[other]))!.rows[0].n,'3');
    const standaloneApp=buildApp();standaloneApp.log.level='silent';
    try {
      const headers={authorization:'Bearer '+(await createSession(user,ws)).token};
      const route='/api/v1/generation-tasks/'+other;
      const planned=await standaloneApp.inject({method:'POST',url:route+'/retry-plan',headers});
      assert.equal(planned.statusCode,200,planned.body);
      assert.equal(planned.json().data.localProcessingOnly,true);
      const payload={retryOperationId:planned.json().data.operationId};
      const results=await Promise.all([1,2].map(()=>standaloneApp.inject({method:'POST',url:route+'/retry',headers,payload})));
      for(const result of results)assert.equal(result.statusCode,200,result.body);
      assert.equal((await query('SELECT retry_count FROM generation_tasks WHERE id=$1',[other]))!.rows[0].retry_count,1);
      assert.equal(creates,3,'completed standalone retries must not resubmit model jobs');
      await render();
      assert.equal(creates,3,'local processing must reuse every saved shot');
      assert.equal(downloads,2,'local processing must not download from the model provider again');
    } finally {await standaloneApp.close();}
  }finally{rmSync(mediaDir,{recursive:true,force:true});await restore();if(originalRedis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=originalRedis;}
});
