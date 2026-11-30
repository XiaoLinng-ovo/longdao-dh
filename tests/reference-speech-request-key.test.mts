import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {referenceSpeechRequestKey,type ReferenceSpeechKind} from '../apps/server/src/infrastructure/reference-speech-request-key.ts';

test('reference speech keys exactly preserve all historical request formats',()=>{
  const suffixes:Record<ReferenceSpeechKind,string>={audio:'2',repair:'2',boundary:'boundary-v1','primary-repair':'repair-v2','secondary-repair':'repair-v2',ocr:'subtitle-ocr-v1'};
  for(const [kind,suffix] of Object.entries(suffixes)){
    for(const workspaceId of ['workspace-a','workspace-b']){
      const input={workspaceId,runId:'original-run',chunkId:'original-chunk',kind:kind as ReferenceSpeechKind,attempts:2};
      assert.equal(referenceSpeechRequestKey(input),createHash('sha256').update([workspaceId,input.runId,input.chunkId,suffix].join(':')).digest('hex'));
      assert.notEqual(referenceSpeechRequestKey(input),referenceSpeechRequestKey({...input,chunkId:'different-chunk'}));
    }
  }
  const input={workspaceId:'w',runId:'r',chunkId:'c',kind:'audio' as const,attempts:1};
  assert.notEqual(referenceSpeechRequestKey(input),referenceSpeechRequestKey({...input,attempts:2}));
  for(const attempts of [0,-1,NaN,1.5,Infinity])assert.throws(()=>referenceSpeechRequestKey({...input,attempts}),{code:'SPEECH_REQUEST_PROOF_INVALID'});
  assert.throws(()=>referenceSpeechRequestKey({...input,kind:'visual' as ReferenceSpeechKind}),{code:'SPEECH_REQUEST_PROOF_INVALID'});
});
