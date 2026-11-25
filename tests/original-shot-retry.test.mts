import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planOriginalShotRetry,shotRetryAction } from '../apps/server/src/modules/original-shot-retry.ts';
import { generateOriginalClip, readVideoJob } from '../apps/server/src/infrastructure/ai-providers/video.ts';

test('legacy retry allows only one empty marker backed by definite submission rejection',async()=>{
  const task={parameters:{},error_code:'VIDEO_PROVIDER_HTTP_ERROR',error_message:'提交视频镜头接口返回 HTTP 403'};
  const marker={id:'empty',asset_id:null,provider_job_id:null,provider_config_fingerprint:null};
  const plan=(row:unknown,states:unknown[])=>planOriginalShotRetry({query:async(sql:string)=>({rows:sql.includes('FROM generation_tasks')?[row]:states})} as never,'workspace','task');
  assert.equal((await plan(task,[marker])).shots[0].action,'submit');
  await assert.rejects(plan({...task,error_code:'VIDEO_SUBMISSION_UNCERTAIN'},[marker]),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
  await assert.rejects(plan(task,[marker,{...marker,id:'other'}]),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
  await assert.rejects(plan(task,[{...marker,provider_config_fingerprint:'existing-config'}]),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
  await assert.rejects(plan({...task,error_message:'提交视频镜头接口返回 HTTP 500'},[marker]),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
});

test('retry actions distinguish terminal failures, pending jobs and downloadable outputs',()=>{
  assert.equal(shotRetryAction('saved',null),'reuse');
  for(const status of ['failed','cancelled'])assert.equal(shotRetryAction(null,{id:'job',status}),'regenerate');
  assert.equal(shotRetryAction(null,{id:'job',status:'completed'}),'download');
  for(const status of ['queued','in_progress'])assert.equal(shotRetryAction(null,{id:'job',status}),'resume');
  assert.equal(shotRetryAction(null,null,true),'submit');
  assert.throws(()=>shotRetryAction(null,null),{code:'VIDEO_SUBMISSION_UNCERTAIN'});
});

test('async HTTP 200 failure retains safe reason without downloading, generating or leaking secrets',async t=>{
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(String(url));assert.equal(options?.method,'GET');
    return Response.json({id:'failed-job',status:'failed',error:{code:'InternalError',message:'The API key status is not active. secret-fixture https://private.invalid/prompt',upstream_request_id:'opaque-request-123'}});
  });
  const config={configId:'fixture',baseUrl:'https://ai.longdaoec.com',apiKey:'secret-fixture',model:'seedance-2.0',size:'720x1280' as const,durationSeconds:15};
  const job=await readVideoJob(config,'failed-job');
  assert.equal(job.error?.code,'InternalError');
  assert.equal(job.error?.upstreamRequestId,'opaque-request-123');
  assert.match(job.error!.message,/凭证未激活/);assert.doesNotMatch(JSON.stringify(job),/secret-fixture|private.invalid/);
  let statuses=0;
  await assert.rejects(()=>generateOriginalClip({config,prompt:'',reference:Buffer.alloc(0),seconds:7,existingJobId:'failed-job',
    onSubmitted:async()=>assert.fail('must not submit'),onJobStatus:async()=>{statuses++;}}),{code:'VIDEO_PROVIDER_JOB_FAILED',upstreamCode:'InternalError',upstreamRequestId:'opaque-request-123'});
  assert.equal(statuses,1);assert.equal(calls.length,2);assert.ok(calls.every(u=>!u.endsWith('/content')));
});

test('same-key eight plus seven second fresh attempts use separate idempotency keys and both download',async t=>{
  const creates:Array<Record<string,unknown>>=[];let downloads=0;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=','base64');
  const mp4=Buffer.alloc(128);mp4.write('ftyp',4);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(String(url).endsWith('/pricing'))return Response.json({...JSON.parse(options!.body as string),pricing_version:'mock-quote'});
    if(options?.method==='POST'){
      const form=options.body as FormData;
      creates.push({key:(options.headers as Record<string,string>).Authorization,idempotency:(options.headers as Record<string,string>)['Idempotency-Key'],seconds:form.get('seconds'),audio:form.get('generate_audio')});
      return Response.json({id:'job-'+form.get('seconds'),status:'completed',seconds:form.get('seconds')});
    }
    assert.ok(String(url).endsWith('/content'));downloads++;return new Response(mp4);
  });
  for(const seconds of [8,7])await generateOriginalClip({config:{configId:'fixture',baseUrl:'https://ai.longdaoec.com',apiKey:'fixture',model:'seedance-2.0',size:'720x1280',durationSeconds:15,audioMode:'model-native'},prompt:'saved shot',reference:png,seconds,idempotencyKey:'attempt-'+seconds,onSubmitted:async()=>undefined});
  assert.equal(creates.length,2);assert.equal(downloads,2);assert.equal(creates[0].key,creates[1].key);assert.notEqual(creates[0].idempotency,creates[1].idempotency);
  assert.deepEqual(creates.map(c=>c.seconds),['8','7']);assert.ok(creates.every(c=>c.audio==='true'));
});
