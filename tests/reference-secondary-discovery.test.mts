import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverLocalSecondaryAsr } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
test('secondary recognizer discovery only accepts one explicit local fallback for the configured primary',async()=>{
  const saved=globalThis.fetch,primary='faster-whisper-large-v3-turbo',model={id:'faster-whisper-small',capability:'transcription',owned_by:'local',fallback_for:primary,revision:'a'.repeat(64)};
  const config={baseUrl:'http://local-speech.invalid/v1',apiKey:'fixture',configId:'fixture',transcriptionModel:primary,speechModel:'',voice:''};
  let data:unknown[]=[model];
  globalThis.fetch=async(url,options)=>{assert.equal(String(url),'http://local-speech.invalid/v1/models');assert.equal(options?.redirect,'error');return Response.json({data});};
  try{
    assert.deepEqual(await discoverLocalSecondaryAsr(config),{model:model.id,revision:model.revision});
    for(const change of [{owned_by:'external'},{fallback_for:'other-primary'},{id:'external-paid-transcription'},{revision:''},{capability:'speech'}]){data=[{...model,...change}];assert.equal(await discoverLocalSecondaryAsr(config),null);}
    data=[model,model];assert.equal(await discoverLocalSecondaryAsr(config),null);data=[];assert.equal(await discoverLocalSecondaryAsr(config),null);
  }finally{globalThis.fetch=saved;}
});
