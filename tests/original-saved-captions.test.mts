import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedNativeCaptions } from '../apps/server/src/infrastructure/original-saved-captions.ts';
import { parseCaptionContent, resolveCaptionContent } from '../packages/contracts/caption-content.mjs';
import { remixSubtitles } from '../apps/server/src/infrastructure/source-remix.ts';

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

test('legacy timed captions become cues while production notes never enter ASS text',()=>{
  const subtitle='0—3秒：赶着出门，换下的袜子还没洗？\n3—6秒：1. EO灭菌，独立包装\n6—9秒：免洗日抛，开袋直接穿\n3—9秒两条均标：用户提供的商品卖点';
  const captions=savedNativeCaptions({voiceover:'保留口播',subtitle},9);
  assert.deepEqual(captions.map(c=>[c.outputStartSeconds,c.outputEndSeconds,c.voiceover]),[
    [0,3,'赶着出门，换下的袜子还没洗？'],[3,6,'EO灭菌，独立包装'],[6,9,'免洗日抛，开袋直接穿'],
  ]);
  const ass=remixSubtitles(captions);
  assert.ok(ass.includes('EO灭菌，独立包装'));
  assert.ok(!ass.includes('3—6秒'));
  assert.ok(!ass.includes('均标'));
  assert.ok(!ass.includes('用户提供的商品卖点'));
});

test('global script times are converted using planned shot start, including decimal seconds',()=>{
  const captions=savedNativeCaptions({voiceover:'原文',subtitle:'13—16.5秒：面料展示\n16.5—20秒：织纹细节'},7,undefined,13);
  assert.deepEqual(captions.map(c=>[c.outputStartSeconds,c.outputEndSeconds,c.voiceover]),[[0,3.5,'面料展示'],[3.5,7,'织纹细节']]);
  assert.deepEqual(resolveCaptionContent('0-2秒：局部时间',4,9).cues,[{text:'局部时间',startSeconds:0,endSeconds:2}]);
});

test('plain copy preserves specifications, numbering and duration claims',()=>{
  for(const subtitle of ['7A级抑味，500ml容量','等待3—6秒再看效果','1. 独立包装','24—27℃适用','3—6秒内完成']){
    assert.equal(parseCaptionContent(subtitle).cues[0].text,subtitle);
  }
  assert.equal(savedNativeCaptions({voiceover:'口播',subtitle:'字幕：独立包装'},4)[0].voiceover,'独立包装');
});

test('unresolvable timing falls back to saved voiceover without printing instructions',()=>{
  const captions=savedNativeCaptions({voiceover:'原始口播',subtitle:'30—40秒：无法对齐'},4,undefined,9);
  assert.equal(captions[0].voiceover,'原始口播');
  assert.equal(captions[0].timeBasis,'shot');
  assert.deepEqual(savedNativeCaptions({voiceover:'原始口播',subtitle:'来源标签：用户提供的商品卖点'},4),[]);
});
