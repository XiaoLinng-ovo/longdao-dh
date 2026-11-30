import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planReferenceAudio, referenceAnalysisPolicy as policy, validateReferenceMedia } from '../apps/server/src/infrastructure/reference-analysis-policy.ts';
import { isSilentReferenceWav, mergeReferenceAudio } from '../apps/server/src/infrastructure/reference-audio.ts';
import { referenceRolloutSelected } from '../apps/server/src/modules/reference-analysis-rollout.ts';

test('every duration through 600 seconds has full, bounded, contiguous primary and overlap ranges',()=>{
  for(let duration=0.125;duration<=600;duration+=0.125) {
    const chunks=planReferenceAudio(duration,[24,49,NaN,-1,999]);
    assert.equal(chunks[0].start,0);
    assert.equal(chunks.at(-1)!.end,duration);
    assert.ok(chunks.length<=policy.maxChunks);
    chunks.forEach((chunk,i)=>{
      assert.equal(chunk.start,i?chunks[i-1].end:0);
      assert.ok(chunk.end>chunk.start);
      assert.ok(chunk.end-chunk.start<=30);
      assert.ok(chunk.inputStart<=chunk.start&&chunk.inputEnd>=chunk.end);
      assert.ok(chunk.inputStart>=0&&chunk.inputEnd<=duration);
      assert.ok(chunk.inputEnd-chunk.inputStart<=31.5);
    });
  }
  assert.equal(planReferenceAudio(95.333).length,4);
  assert.equal(planReferenceAudio(600).length,24);
  assert.equal(planReferenceAudio(100,[24,48,74])[0].end,24);
});

test('source limits do not silently truncate seconds, bytes or invalid measurements',()=>{
  assert.doesNotThrow(()=>validateReferenceMedia(600,262144000));
  for(const duration of [601,600.001,0,-1,NaN,Infinity])assert.throws(()=>validateReferenceMedia(duration,1),{code:'REFERENCE_DURATION_EXCEEDED'});
  for(const bytes of [262144001,0,-1,NaN,1.2])assert.throws(()=>validateReferenceMedia(1,bytes),{code:'REFERENCE_SIZE_EXCEEDED'});
});

test('word timestamps assign overlapping speech once and preserve repeated words at different times',()=>{
  const chunks=planReferenceAudio(50);
  const word=(text:string,start:number,end:number)=>({word:text,start,end,probability:.98});
  const result=mergeReferenceAudio([
    {plan:chunks[0],silent:false,transcript:{text:'好好看',segments:[{start:24,end:25.5,text:'好好看',words:[word('好',24,24.3),word('好',24.4,24.7),word('看',25.1,25.5)]}]}},
    {plan:chunks[1],silent:false,transcript:{text:'好看结尾',segments:[{start:.15,end:25.5,text:'好看结尾',words:[word('好',.15,.45),word('看',.85,1.25),word('结尾',24.5,25.5)]}]}},
  ],50);
  assert.deepEqual(result.segments.map(s=>s.text),['好好','看结尾']);
  assert.equal(result.segments[1].end,49.75);
  assert.equal(result.segments[0].words![0].probability,.98);
});

test('missing words at a cut boundary and incomplete chunk coverage fail rather than invent text',()=>{
  const plans=planReferenceAudio(50);
  const first={plan:plans[0],silent:false,transcript:{text:'不清楚的边界',segments:[{start:24.5,end:25.5,text:'不清楚的边界'}]}};
  assert.throws(()=>mergeReferenceAudio([first,{plan:plans[1],silent:true,transcript:null}],50),{code:'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN'});
  assert.throws(()=>mergeReferenceAudio([{plan:plans[0],silent:true,transcript:null}],50),/incomplete/);
});

test('near-digital silence is distinct from speech, music and malformed audio',()=>{
  const wav=Buffer.alloc(44+3200);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVE',8);wav.write('fmt ',12);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(3200,40);
  assert.equal(isSilentReferenceWav(wav),true);
  const tone=Buffer.from(wav);tone.writeInt16LE(1000,200);assert.equal(isSilentReferenceWav(tone),false);
  assert.equal(isSilentReferenceWav(Buffer.from('not audio')),false);
  const wrongRate=Buffer.from(wav);wrongRate.writeUInt32LE(48000,24);assert.equal(isSilentReferenceWav(wrongRate),false);
});

test('grey rollout is stable, tenant-scoped and opt-in at zero percent',()=>{
  assert.equal(referenceRolloutSelected('a','video',0),false);
  assert.equal(referenceRolloutSelected('a','video',100),true);
  assert.equal(referenceRolloutSelected('a','video',NaN),false);
  const selected=Array.from({length:1000},(_,i)=>referenceRolloutSelected('a',String(i),10));
  assert.ok(selected.filter(Boolean).length>60&&selected.filter(Boolean).length<140);
  assert.deepEqual(selected,Array.from({length:1000},(_,i)=>referenceRolloutSelected('a',String(i),10)));
  assert.notDeepEqual(selected,Array.from({length:1000},(_,i)=>referenceRolloutSelected('b',String(i),10)));
});
