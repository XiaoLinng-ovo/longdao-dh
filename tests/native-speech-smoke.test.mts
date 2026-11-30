import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertNativeTranscript} from '../apps/server/src/infrastructure/original-execution.ts';
import {transcribeSpeech,validateTranscript} from '../apps/server/src/infrastructure/ai-providers/speech.ts';

const config={baseUrl:'https://speech.invalid',apiKey:'offline',configId:'fixture',transcriptionModel:'fixture-asr',speechModel:'unused',voice:'unused'};
const good=()=>Response.json({language:'zh',segments:[{start:0,end:2,text:'先看整体',avg_logprob:-0.1}]});

test('keyed recovery never retries an uncertain transport or HTTP failure inside the same request',async t=>{
  for(const mode of['connection','body','server']){
    let calls=0;
    t.mock.method(globalThis,'fetch',async()=>{
      calls++;
      if(mode==='connection')throw new TypeError('lost');
      if(mode==='server')return new Response('',{status:503});
      return new Response(new ReadableStream({start(controller){controller.error(new TypeError('lost body'));}}));
    });
    await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4,1000,{queueTimeoutMs:1000,maxAttempts:3,requestKey:'a'.repeat(64)}),
      {code:mode==='server'?'SPEECH_API_UNAVAILABLE':'SPEECH_CONNECTION_FAILED'});
    assert.equal(calls,1);
  }
});

test('smoke: prose colons are punctuation, numeric ratios remain meaningful',()=>{
  assert.doesNotThrow(()=>assertNativeTranscript('注意：先看整体，再看细节。','注意先看整体再看细节'));
  assert.throws(()=>assertNativeTranscript('比例1:2。','比例12。'));
  assert.throws(()=>assertNativeTranscript('比例1:2。','比例2:1。'));
});

test('smoke: interrupted response body is transient and can recover',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    if(++calls===1)return new Response(new ReadableStream({pull(controller){controller.error(new TypeError('mock connection reset'));}}));
    return good();
  });
  assert.equal((await transcribeSpeech(config,Buffer.from('mock'),4)).text,'先看整体');
  assert.equal(calls,2);
});

test('smoke: persistent transport failure stops after three attempts',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw new TypeError('mock disconnected');});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4),{code:'SPEECH_CONNECTION_FAILED',retryable:true});
  assert.equal(calls,3);
});

test('smoke: authentication rejection is not repeatedly retried',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('',{status:401});});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4),{code:'SPEECH_API_UNAVAILABLE',retryable:false});
  assert.equal(calls,1);
});

test('smoke: malformed JSON is not classified as a recoverable network error',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('not json');});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4),{code:'SPEECH_RESPONSE_INVALID',retryable:false});
  assert.equal(calls,1);
});

test('smoke: the total deadline includes retry backoff',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('',{status:503});});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4,30),{code:'SPEECH_TIMEOUT'});
  assert.equal(calls,1);
});

test('smoke: body deadline works even if transport ignores abort',async t=>{
  let cancelled=false;
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;}})));
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4,30),{code:'SPEECH_TIMEOUT'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(cancelled,true,'a timed-out response must be cancelled, not merely abandoned');
});

test('smoke: persistent body interruption has a bounded retry budget',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(new ReadableStream({start(controller){controller.error(new TypeError('reset'));}}));});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4),{code:'SPEECH_CONNECTION_FAILED',retryable:true});
  assert.equal(calls,3);
});

test('smoke: oversized response is rejected without repeated requests',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('x'.repeat(2*1024*1024+1));});
  await assert.rejects(()=>transcribeSpeech(config,Buffer.from('mock'),4),{code:'SPEECH_RESPONSE_INVALID',retryable:false});
  assert.equal(calls,1);
});

test('smoke: malformed quality and out-of-range words are rejected',()=>{
  for(const segment of [
    {avg_logprob:NaN},{no_speech_prob:1.1},{compression_ratio:-1},
    {words:[{word:'词',start:0,end:2,probability:1.1}]},
    {words:[{word:'词',start:0,end:3,probability:0.9}]},
  ])assert.throws(()=>validateTranscript({segments:[{start:0,end:2,text:'先看整体',...segment}]},4),{code:'SPEECH_RESPONSE_INVALID'});
});
