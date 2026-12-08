import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { safeVideoRejectionReason, videoRejectionReceipt, scriptRejectionFeedback, videoFailureCategory } from '../apps/server/src/infrastructure/video-rejection.ts';

test('only explicit content rejection with a reason enables revision, never technical errors or unknown submission', () => {
  const base={id:'task',stage:'generate',status:'failed',variant:1};
  for(const code of ['invalid_api_key','insufficient_quota','rate_limit_exceeded','invalid_request_error','InputImageSensitiveContentDetected',undefined])
    assert.equal(videoRejectionReceipt({...base,video_attempt:{stage:'submit',upstreamCode:code,contentRejectionReason:'content policy text'}}),undefined);
  for(const stage of ['quote','download'])assert.equal(videoRejectionReceipt({...base,video_attempt:{stage,upstreamCode:'content_policy_violation',contentRejectionReason:'reason'}}),undefined);
  assert.equal(videoRejectionReceipt({...base,video_attempt:{stage:'poll',upstreamCode:'ContentModerationFailed'}}),undefined);
  const receipt=videoRejectionReceipt({...base,video_attempt:{stage:'poll',upstreamCode:'ContentModerationFailed',contentRejectionReason:'不允许的效果承诺'}})!;
  assert.equal(receipt.reason,'不允许的效果承诺');
  assert.equal(videoRejectionReceipt({...base,status:'running',video_attempt:{stage:'poll',upstreamCode:'ContentModerationFailed',contentRejectionReason:'reason'}}),undefined);
  assert.equal(videoFailureCategory('InputImageSensitiveContentDetected'),'reference');
  assert.equal(videoFailureCategory('invalid_api_key'),'authentication');
});

test('diagnostics redact credentials and links, bound length and flatten revision history',()=>{
  const reason=safeVideoRejectionReason('ContentModerationFailed','policy: private-key https://example.invalid/private?key=secret Bearer credential api_key=secret sk-testsecret','private-key')!;
  assert.doesNotMatch(reason,/private-key|example.invalid|testsecret|secret|Bearer credential/);
  assert.equal(safeVideoRejectionReason('invalid_request_error','private text'),undefined);
  const script={shots:[{visual:'original'}]};
  let feedback:unknown=null;
  for(let i=0;i<40;i++)feedback=scriptRejectionFeedback('board',[{taskId:'t'+i,variant:1,upstreamCode:'content_policy_violation',reason:'reason'}],script,feedback);
  assert.equal((feedback as any).receipts.length,30);
  assert.equal((feedback as any).previousFeedback,undefined);
  assert.equal((feedback as any).originalConfirmedStoryboard,script);
});

for(const mode of ['submit','poll','auth'] as const)test('provider retains explicit safe rejection reasons: '+mode,async()=>{
  let submits=0;
  const server=createServer((req,res)=>{
    req.resume();
    if(req.method==='POST'){
      submits++;
      if(mode==='poll'){res.end(JSON.stringify({id:'saved-job',status:'queued'}));return;}
      res.statusCode=mode==='auth'?401:400;
      res.end(JSON.stringify({error:{code:mode==='auth'?'invalid_api_key':'content_policy_violation',message:'效果承诺不符合要求 private-key https://example.invalid'}}));return;
    }
    res.end(JSON.stringify({id:'saved-job',status:'failed',error:{code:'ContentModerationFailed',message:'效果承诺不符合要求 private-key'}}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    await assert.rejects(generateOriginalClip({config:{baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1',apiKey:'private-key',model:'fixture',size:'720x1280',durationSeconds:4},
      prompt:'scene',reference:Buffer.from('image'),seconds:4,pollIntervalMs:1,onSubmitted:async()=>{}}),error=>{
      assert.ok(error instanceof VideoProviderError);
      if(mode==='auth')assert.equal(error.contentRejectionReason,undefined);
      else {assert.match(error.contentRejectionReason!,/效果承诺不符合要求/);assert.doesNotMatch(error.contentRejectionReason!,/private-key|example.invalid/);}
      return true;
    });
    assert.equal(submits,1);
  } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
