import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsBoundaryRecovery,boundaryCandidateSupported,boundaryInputFingerprint } from '../apps/server/src/infrastructure/reference-boundary-recovery.ts';
const plan={key:'audio-0',start:0,end:25,inputStart:0,inputEnd:25.75};
const raw={text:'好看',segments:[{start:24.5,end:25.5,text:'好看'}]};
const candidate={text:'好看',segments:[{start:24.5,end:25.5,text:'好看',words:[{word:'好',start:24.5,end:24.9,probability:.99},{word:'看',start:25.1,end:25.5,probability:.99}]}]};
test('boundary recovery only repairs missing word evidence and cannot rewrite original content',()=>{
  assert.equal(boundaryInputFingerprint(plan,candidate),boundaryInputFingerprint({inputEnd:25.75,inputStart:0,end:25,start:0,key:'audio-0'},{segments:[{words:candidate.segments[0].words,text:'好看',end:25.5,start:24.5}],text:'好看'}));
  assert.equal(needsBoundaryRecovery(plan,raw),true);assert.equal(needsBoundaryRecovery(plan,candidate),false);assert.equal(boundaryCandidateSupported(raw,candidate),true);
  assert.equal(boundaryCandidateSupported(raw,{...candidate,segments:[{...candidate.segments[0],text:'很好看'}]}),false);
  assert.equal(boundaryCandidateSupported(raw,{...candidate,segments:[{...candidate.segments[0],words:[{word:'好看',start:24.5,end:25.5,probability:.5}]}]}),false);
  assert.equal(boundaryCandidateSupported(raw,{...candidate,segments:[{...candidate.segments[0],words:[{word:'19元',start:24.5,end:25.5,probability:.99}]}]}),false);
  assert.equal(needsBoundaryRecovery(plan,{text:'好看',segments:[{start:2,end:3,text:'好看'}]}),false);
  assert.equal(needsBoundaryRecovery(plan,{text:'好看',segments:[{...raw.segments[0],words:[]}]}),true);
  assert.equal(needsBoundaryRecovery(plan,{text:'好看',segments:[{...candidate.segments[0],words:[candidate.segments[0].words[0]]}]}),true);
});
