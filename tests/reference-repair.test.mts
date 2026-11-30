import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessAcousticRepair } from '../apps/server/src/infrastructure/reference-repair.ts';
import { referencePauseBoundaries } from '../apps/server/src/infrastructure/reference-audio.ts';

const segment=(text:string,probability=.99)=>({start:0,end:2,text,words:[{word:text,start:0,end:2,probability}]});
test('acoustic repair requires words, confidence, close wording and exact sensitive tokens',()=>{
  assert.equal(assessAcousticRepair(segment('这个面霜很好用'),[segment('这个面霜很实用')]).eligible,true);
  for(const [original,candidate] of [['只要19元','只要99元'],['并不是医用','就是医用'],['买一件','买两件'],['这个商品很小巧','这个商品有医疗功效']]) {
    assert.equal(assessAcousticRepair(segment(original),[segment(candidate)]).eligible,false);
  }
  assert.equal(assessAcousticRepair(segment('这个商品很好用'),[segment('这个商品很好用',.6)]).eligible,false);
  assert.equal(assessAcousticRepair(segment('这个商品很好用'),[{start:0,end:2,text:'这个商品很好用'}]).eligible,false);
  assert.equal(assessAcousticRepair(segment('这个商品很好用'),[{...segment('这个商品很好用'),words:[{word:'商品',start:0,end:2,probability:.99}]}]).eligible,false,'one confident word cannot certify an entire sentence');
  for(const [original,candidate]of [['温度-20度','温度20度'],['比例1:2','比例12'],['售价$199','售价199'],['非医用商品','医用商品']])assert.equal(assessAcousticRepair(segment(original),[segment(candidate)]).eligible,false);
});
test('quiet acoustic intervals suggest natural pause boundaries, not invented sentence or speech labels',()=>{
  const pcm=Buffer.alloc(4000*2*5);
  for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(2000,i);
  pcm.fill(0,4000*2*2,4000*2*3);
  const pauses=referencePauseBoundaries(pcm,4000,5);
  assert.equal(pauses.length,1);assert.ok(pauses[0]>=2.4&&pauses[0]<=2.6);
});
