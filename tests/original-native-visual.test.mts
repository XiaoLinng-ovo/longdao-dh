import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertNativeTextFree } from '../apps/server/src/infrastructure/original-native-visual.ts';
import { assertSubtitleOcrAvailable, extractBurnedSubtitles, defaultSpeechSettings } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';

test('native text check distinguishes no text from suspected burned captions requiring review', () => {
  assert.equal(assertNativeTextFree({model:'rapidocr-zh',segments:[]}).status,'no-text-detected');
  assert.throws(()=>assertNativeTextFree({model:'rapidocr-zh',segments:[{start:0.5,end:1.5,text:'先看整体',confidence:0.94}]}), (error:any)=>{
    assert.equal(error.code,'ORIGINAL_NATIVE_BURNED_TEXT_REVIEW_REQUIRED');
    assert.equal(error.details.reviewRequired,true);assert.equal(error.details.detectedTextCount,1);
    assert.match(error.details.detectedTextJson,/先看整体/);return true;
  });
});

test('OCR preflight and strict parsing fail closed rather than reporting malformed results as text-free', async () => {
  const fetch=globalThis.fetch,config={...defaultSpeechSettings,baseUrl:'http://127.0.0.1:9999/v1',apiKey:'fixture'};
  let mode='missing';
  globalThis.fetch=async (input)=>{
    if(String(input).endsWith('/models'))return Response.json({data:mode==='ready'?[{id:'rapidocr-zh',capability:'subtitle-ocr'}]:[]});
    assert.match(String(input),/\/v1\/video\/subtitles$/);
    return Response.json({model:'rapidocr-zh',segments:mode==='malformed'?[{text:'ignored noise'}]:[]});
  };
  try{
    await assert.rejects(()=>assertSubtitleOcrAvailable(config),{code:'SUBTITLE_OCR_UNAVAILABLE'});
    mode='ready';await assertSubtitleOcrAvailable(config);
    assert.deepEqual((await extractBurnedSubtitles(config,Buffer.from('fixture'),0.5,4,{strict:true})).segments,[]);
    mode='malformed';await assert.rejects(()=>extractBurnedSubtitles(config,Buffer.from('fixture'),0.5,4,{strict:true}),/OCR.*无效/);
  }finally{globalThis.fetch=fetch;}
});

test('OCR preflight preserves task cancellation before any network request', async () => {
  const fetch=globalThis.fetch,stopped=Object.assign(new Error('fixture task stopped'),{code:'TASK_STOPPED'});
  globalThis.fetch=async ()=>{assert.fail('cancelled tasks must not query OCR');};
  try{
    await assert.rejects(()=>withTaskAccess(async()=>{throw stopped;},()=>assertSubtitleOcrAvailable({...defaultSpeechSettings,baseUrl:'http://127.0.0.1:9999',apiKey:'fixture'})),error=>error===stopped);
  }finally{globalThis.fetch=fetch;}
});
