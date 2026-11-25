import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cachedOriginalSpeech,originalSpeechFingerprint,preflightOriginalSpeech,speechExecutionFingerprint,validateSpeechBytes,type OriginalSpeechStore,type PreparedOriginalSpeech} from '../apps/server/src/infrastructure/original-speech.ts';
import {planOriginalTiming} from '../apps/server/src/infrastructure/original-timing.ts';
import type {OriginalShot} from '../apps/server/src/infrastructure/original-plan.ts';
const config={configId:'fixture',baseUrl:'http://127.0.0.1/v1',apiKey:'SECRET_KEY',speechModel:'fixture',voice:'voice1',transcriptionModel:'fixture'};
const shot={index:1,durationSeconds:5,voiceover:'五秒配音'} as OriginalShot;
function memoryStore(){
  let state:'new'|'pending'|'ready'='new',saved:PreparedOriginalSpeech|undefined;
  const store:OriginalSpeechStore={async claim(){if(state==='new'){state='pending';return 'claimed';}return state==='ready'?'ready':'uncertain';},
    async read(){if(!saved)throw Error('missing');return saved;},async save(value){saved=value;state='ready';}};
  return store;
}
test('last version speech failure prevents every new video dispatch',async()=>{
  let reads=0,videos=0;
  const work=async()=>{await preflightOriginalSpeech({plans:[{shots:[shot]},{shots:[shot]}],durationSeconds:5,strict:true,
    load:async()=>({bytes:Buffer.alloc(0),durationSeconds:++reads===2?6:4})});videos++;};
  await assert.rejects(work,{code:'ORIGINAL_SPEECH_TOO_LONG'});assert.equal(reads,2);assert.equal(videos,0);
});
test('all shots of all versions are tested, strict speech is natural and legacy timing remains compatible',async()=>{
  const seen:string[]=[];
  await preflightOriginalSpeech({plans:[{shots:[shot,shot]},{shots:[shot]}],durationSeconds:10,strict:true,
    load:async(_,v,s)=>{seen.push(v+':'+s);return {bytes:Buffer.alloc(0),durationSeconds:5.25};}});
  assert.deepEqual(seen,['0:0','0:1','1:0']);
  assert.equal(planOriginalTiming({startFrame:0,requestedDurationSeconds:4,speechDurationSeconds:6}).speechTiming.tempo,1.5);
  assert.throws(()=>planOriginalTiming({startFrame:0,requestedDurationSeconds:5,speechDurationSeconds:5.251,maxSpeechTempo:1.05}),{code:'ORIGINAL_SPEECH_TOO_LONG'});
});
test('durable speech is reused exactly after later failure without another synthesis',async()=>{
  const store=memoryStore();let calls=0;
  const prepare=()=>cachedOriginalSpeech({store,synthesize:async()=>{calls++;return Buffer.from('exact audio');},inspect:async()=>4.2});
  const first=await prepare(),second=await prepare();assert.equal(calls,1);assert.equal(second.bytes,first.bytes);assert.equal(second.durationSeconds,4.2);
});
test('uncertain requests, cancellation and save failure never trigger blind paid synthesis retries',async()=>{
  for(const failAt of ['dispatch','save','cancel']){
    const store=memoryStore();let calls=0;
    if(failAt==='save')store.save=async()=>{throw Error('storage failed');};
    const prepare=()=>cachedOriginalSpeech({store,synthesize:async()=>{calls++;if(failAt!=='save')throw Error(failAt);return Buffer.from('audio');},inspect:async()=>4});
    await assert.rejects(prepare);await assert.rejects(prepare,{code:'ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN'});assert.equal(calls,1);
  }
});
test('overlong speech stays cached rather than repeatedly charging for the same rejected audio',async()=>{
  const store=memoryStore();let calls=0;
  const load=()=>cachedOriginalSpeech({store,synthesize:async()=>{calls++;return Buffer.from('audio');},inspect:async()=>7});
  for(let i=0;i<2;i++)await assert.rejects(()=>preflightOriginalSpeech({plans:[{shots:[shot]}],load,strict:true,durationSeconds:5}),{code:'ORIGINAL_SPEECH_TOO_LONG'});
  assert.equal(calls,1);
});
test('speech fingerprints invalidate text, target, language, voice, model, connection and credentials without leaking secrets',()=>{
  const key=originalSpeechFingerprint(config,'文本','zh-CN',5);
  for(const next of [{voice:'voice2'},{speechModel:'other'},{baseUrl:'http://other/v1'},{apiKey:'other'},{configId:'other'}])assert.notEqual(originalSpeechFingerprint({...config,...next},'文本','zh-CN',5),key);
  assert.notEqual(originalSpeechFingerprint(config,'新文本','zh-CN',5),key);assert.notEqual(originalSpeechFingerprint(config,'文本','en-US',5),key);
  assert.notEqual(originalSpeechFingerprint(config,'文本','zh-CN',10),key);
  assert.match(speechExecutionFingerprint(config),/^[a-f0-9]{64}$/);assert.ok(!key.includes('SECRET_KEY'));
  assert.equal(speechExecutionFingerprint({...config,baseUrl:'http://127.0.0.1/v1/'}),speechExecutionFingerprint(config));
});
test('corrupt speech cache is blocked, never treated as fresh audio',()=>{
  assert.throws(()=>validateSpeechBytes(Buffer.from('<html>error</html>')),{code:'ORIGINAL_SPEECH_CACHE_INVALID'});
});
