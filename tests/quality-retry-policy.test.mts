import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { qualityRetryPolicy, adaptationRetryInstruction, scriptValidationRetryFeedback } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { canRetryOutputDelivery, outputDeliveryRetryPolicy, withOutputDeliveryRetries, publicAssetDeliverySql } from '../apps/server/src/modules/output-delivery-policy.ts';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';

const outage=()=>new VideoProviderError('VIDEO_PROVIDER_CONNECTION_FAILED','temporary','poll');

test('script and delivery share a fixed two-retry policy with adaptation-specific enum feedback',()=>{
  assert.equal(qualityRetryPolicy.maxRetries,2);assert.equal(outputDeliveryRetryPolicy,qualityRetryPolicy);
  assert.ok(Object.isFrozen(qualityRetryPolicy));
  assert.ok(scriptValidationRetryFeedback({code:'ORIGINAL_ADAPTATION_INVALID',message:'枚举错误'})!.includes(adaptationRetryInstruction));
  assert.equal(scriptValidationRetryFeedback({code:'ORIGINAL_PLAN_INVALID',message:'缺少画面'}),'缺少画面');
  for(const error of [null,{},new Error('cancelled'),{code:'FISSION_FACT_CHECK_UNAVAILABLE'},{code:'ACCOUNT_ACCESS_REVOKED'}])assert.equal(scriptValidationRetryFeedback(error),undefined);
});

test('delivery resumes at most twice and rethrows the final failure without accepting a result',async()=>{
  let calls=0;const retries:number[]=[];
  const result=await withOutputDeliveryRetries(async()=>{if(++calls<3)throw outage();return 'qualified';},{onRetry:async retry=>{retries.push(retry);}});
  assert.equal(result,'qualified');assert.equal(calls,3);assert.deepEqual(retries,[1,2]);
  calls=0;const failure=outage();
  await assert.rejects(()=>withOutputDeliveryRetries(async()=>{calls++;throw failure;}),error=>error===failure);
  assert.equal(calls,3);
});

test('explicit zero, remaining allowance and cancellation constrain automatic recovery',async()=>{
  for(const [maxRetries,attempts] of [[0,1],[1,2],[2,3],[20,3],[-1,1],[NaN,1]]){
    let calls=0;await assert.rejects(()=>withOutputDeliveryRetries(async()=>{calls++;throw outage();},{maxRetries}));assert.equal(calls,attempts);
  }
  let calls=0;const cancelled=Object.assign(new Error('cancelled'),{code:'GENERATION_EXECUTION_REPLACED'});
  await assert.rejects(()=>withOutputDeliveryRetries(async()=>{calls++;throw outage();},{onRetry:async()=>{throw cancelled;}}),error=>error===cancelled);
  assert.equal(calls,1);
});

test('unsafe submissions, terminal jobs, unsupported parameters and quality failures never trigger automatic re-generation',async()=>{
  const errors=[new VideoProviderError('VIDEO_SUBMISSION_UNCERTAIN','unknown','submit'),
    new VideoProviderError('VIDEO_PROVIDER_HTTP_ERROR','rejected','submit',503),
    new VideoProviderError('VIDEO_PROVIDER_JOB_FAILED','failed','poll'),
    new VideoProviderError('VIDEO_PROVIDER_JOB_CANCELLED','cancelled','poll'),
    new VideoProviderError('VIDEO_PROVIDER_DURATION_MISMATCH','wrong seconds','poll'),
    new VideoProviderError('VIDEO_PROVIDER_HTTP_ERROR','unauthorized','poll',401),
    {code:'OUTPUT_CONTENT_INSUFFICIENT',stage:'download'},
    {code:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',stage:'poll'},
    {code:'ACCOUNT_ACCESS_REVOKED',stage:'poll'}];
  for(const error of errors){assert.equal(canRetryOutputDelivery(error),false);let calls=0;
    await assert.rejects(()=>withOutputDeliveryRetries(async()=>{calls++;throw error;}),value=>value===error);assert.equal(calls,1);}
  for(const stage of ['poll','download'] as const){
    assert.ok(canRetryOutputDelivery(new VideoProviderError('VIDEO_GENERATION_TIMEOUT','timeout',stage)));
    for(const status of [408,429,500,502,503,504])assert.ok(canRetryOutputDelivery(new VideoProviderError('VIDEO_PROVIDER_HTTP_ERROR','temporary',stage,status)));
  }
  const sql=publicAssetDeliverySql();assert.ok(sql.includes("NOT IN ('candidate','quarantined')"));
  assert.ok(sql.includes("oq_candidate.decision IN ('qualified','qualified-with-warnings')"));
  assert.match(sql,/oq_report.report=oq_candidate.report/);
});

test('real HTTP recovery queries the same job on the third run and never submits a second paid POST',async()=>{
  let posts=0,polls=0,downloads=0,existingJobId:string|undefined;const retries:number[]=[];
  const mp4=Buffer.alloc(128);mp4.write('ftyp',4);
  const server=createServer((req,res)=>{
    req.resume();res.setHeader('Content-Type','application/json');
    if(req.method==='POST'&&req.url==='/v1/videos'){posts++;res.end(JSON.stringify({id:'saved-job',status:'queued',seconds:5}));return;}
    if(req.url==='/v1/videos/saved-job/content'){downloads++;res.end(mp4);return;}
    assert.equal(req.url,'/v1/videos/saved-job');polls++;
    if(polls<=8){res.statusCode=503;res.end(JSON.stringify({error:{code:'temporary'}}));return;}
    res.end(JSON.stringify({id:'saved-job',status:'completed',seconds:5}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const clip=await withOutputDeliveryRetries(()=>generateOriginalClip({
      config:{configId:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as {port:number}).port,apiKey:'fixture',model:'minimax-h3',size:'720x1280',durationSeconds:5},
      prompt:'Product closeup',reference:Buffer.from('fixture image'),seconds:5,existingJobId,
      onSubmitted:async id=>{existingJobId=id;},pollIntervalMs:1,retryDelayMs:1,timeoutMs:5000,
    }),{onRetry:async retry=>{retries.push(retry);assert.equal(existingJobId,'saved-job');}});
    assert.equal(clip.providerJobId,'saved-job');assert.deepEqual(clip.bytes,mp4);
    assert.equal(posts,1);assert.equal(polls,9);assert.equal(downloads,1);assert.deepEqual(retries,[1,2]);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
