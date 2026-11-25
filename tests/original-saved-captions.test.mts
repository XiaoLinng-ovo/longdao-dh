import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedNativeCaptions } from '../apps/server/src/infrastructure/original-saved-captions.ts';

test('reported homophone mismatch preserves saved Chinese captions without blocking',()=>{
  const voiceover='运动日常，也想穿得合心意。这件男士针织长袖，先看整体，再看细节。';
  const text='运动日常也想穿的核心衣 这件男士针织长袖 先看整体 再看细节';
  assert.deepEqual(savedNativeCaptions({voiceover},8,{text,segments:[{start:0,end:7.5,text}]}),[
    {voiceover,outputStartSeconds:0,outputEndSeconds:8,timeBasis:'shot'},
  ]);
});

test('invalid recognition timestamps fall back rather than corrupt caption timing',()=>{
  const voiceover='先看整体。';
  for(const segments of [[],[{start:-1,end:3,text:voiceover}],[{start:0,end:9,text:voiceover}],[{start:NaN,end:3,text:voiceover}]]){
    assert.equal(savedNativeCaptions({voiceover},4,{text:voiceover,segments})[0].timeBasis,'shot');
  }
});

test('ASR supplies timing only; saved punctuation and words remain authoritative', () => {
  const voiceover='先看整体，再看细节。';
  const captions=savedNativeCaptions({voiceover,subtitle:voiceover}, 4, {text:'先看整体 再看细节',segments:[
    {start:0.2,end:1.5,text:'先看整体'}, {start:1.8,end:3.8,text:'再看细节'},
  ]});
  assert.deepEqual(captions,[
    {voiceover:'先看整体，',outputStartSeconds:0.2,outputEndSeconds:1.5,timeBasis:'asr-segment'},
    {voiceover:'再看细节。',outputStartSeconds:1.8,outputEndSeconds:3.8,timeBasis:'asr-segment'},
  ]);
  assert.equal(captions.map(c=>c.voiceover).join(''),voiceover);
});

test('distinct saved subtitle replaces ASR captions in one shot-timed layer', () => {
  const captions=savedNativeCaptions({voiceover:'先看整体，再看细节。',subtitle:'圆领条纹，细节展示'},4,
    {text:'先看整体，再看细节。',segments:[{start:0.2,end:3.8,text:'先看整体，再看细节。'}]});
  assert.deepEqual(captions,[{voiceover:'圆领条纹，细节展示',outputStartSeconds:0,outputEndSeconds:4,timeBasis:'shot'}]);
  assert.ok(captions.every(c=>!('placement' in c)));
});

test('empty subtitle falls back to saved voiceover even when recognition changes numbers', () => {
  assert.equal(savedNativeCaptions({voiceover:'容量５００ml。',subtitle:''},4,
    {text:'容量500ML',segments:[{start:0.1,end:3,text:'容量500ML'}]})[0].voiceover,'容量５００ml。');
  assert.deepEqual(savedNativeCaptions({voiceover:'容量500ml。',subtitle:''},4,
    {text:'容量600ml',segments:[{start:0.1,end:3,text:'容量600ml'}]}),[{voiceover:'容量500ml。',outputStartSeconds:0,outputEndSeconds:4,timeBasis:'shot'}]);
  assert.deepEqual(savedNativeCaptions({voiceover:'',subtitle:'细节展示'},4),[
    {voiceover:'细节展示',outputStartSeconds:0,outputEndSeconds:4,timeBasis:'shot'},
  ]);
});
