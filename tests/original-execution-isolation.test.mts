import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeAudioDirection, ORIGINAL_EXECUTION_POLICY, COMPILED_ORIGINAL_EXECUTION_POLICY, usesSavedCaptionPolicy } from '../apps/server/src/infrastructure/original-execution.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';

const brief = { name: '针织长袖', facts: ['针织长袖'], appearance: '黑色立领', prohibitedClaims: '', imageAssetIds: [] };
const first = { index: 1, durationSeconds: 8, visual: '无出镜人物，隐藏支撑展示商品', videoPrompt: '旧画面', voiceover: '先看整体，再看细节。', sellingPoint: '针织长袖', factIds: [1], camera: '全貌缓推', transition: '切到第二镜头男模领口' };
const second = { ...first, index: 2, durationSeconds: 7, visual: '成年男模穿着商品，指向左下方两次', voiceover: '越看越喜欢，去详情查看。' };
const plan: OriginalPlan = { title: '展示', creativeConcept: '商品到上身', adaptationNotes: '新创作', publishCopy: '展示', performanceDirection: '镜头1无人物；镜头2成年男模上身，在“越看越喜欢”后停顿。', musicSuggestion:'镜头2成年男模出现，唱出“越看越喜欢”。', shots: [first, second] };

test('new execution policy isolates scene, delivery and dialogue to the current shot', () => {
  const prompt = originalShotPrompt(first, brief, false, nativeAudioDirection(plan));
  assert.equal(JSON.parse(prompt).scene, first.visual);
  assert.equal(JSON.parse(prompt).audio.spokenScript, first.voiceover);
  assert.doesNotMatch(prompt, /男模|越看越喜欢|第二镜头|镜头2/);
  assert.match(JSON.parse(prompt).instruction, /No subtitles/);
});

test('delivery switches override audio suggestions without rewriting confirmed actions or dialogue', () => {
  const shot={...first,soundEffect:'布料摩擦声',music:'轻音乐'};
  const before=structuredClone(shot);
  const prompt=JSON.parse(originalShotPrompt(shot,brief,false,nativeAudioDirection(plan,{language:'zh-CN',voiceover:false,soundEffects:false},COMPILED_ORIGINAL_EXECUTION_POLICY)));
  assert.equal(prompt.audio.spokenScript,'');
  assert.equal(prompt.audio.soundEffect,'');
  assert.equal(prompt.audio.musicSuggestion,'');
  assert.equal(prompt.visual,shot.visual);
  assert.match(prompt.audio.background,/No music, sound effects or ambience/);
  assert.deepEqual(shot,before);
});

test('new native tail reference allows an editorial staging change instead of demanding instant dressing', () => {
  const prompt = JSON.parse(originalShotPrompt(second, brief, true, nativeAudioDirection(plan)));
  assert.equal(prompt.scene, second.visual);
  assert.match(prompt.instruction, /editorial cut/);
  assert.doesNotMatch(prompt.instruction, /Continue its subject, clothing, pose/);
  assert.doesNotMatch(prompt.instruction, /within this continuous shot/);
});

test('legacy paid requests retain the exact original delivery and transition instructions', () => {
  assert.notEqual(ORIGINAL_EXECUTION_POLICY, 'saved-storyboard-native-v1');
  const direction = nativeAudioDirection(plan, undefined, 'saved-storyboard-native-v1');
  const prompt = JSON.parse(originalShotPrompt(first, brief, true, direction));
  assert.equal(prompt.audio.performanceDirection, plan.performanceDirection);
  assert.equal(prompt.audio.musicSuggestion, plan.musicSuggestion);
  assert.equal(prompt.transition, first.transition);
  assert.match(prompt.instruction, /within this continuous shot/);
});
test('compiled execution passes only current shot action, performance, delivery and music and retains caption checks',()=>{
  const shot={...first,action:'手将商品缓慢转动半圈',performance:'无人物出镜',delivery:'在细节两字前短暂停顿',music:'低音量轻打击乐'};
  const prompt=JSON.parse(originalShotPrompt(shot,brief,false,nativeAudioDirection(plan,undefined,COMPILED_ORIGINAL_EXECUTION_POLICY)));
  assert.equal(prompt.action,shot.action);assert.equal(prompt.performance,shot.performance);
  assert.equal(prompt.audio.performanceDirection,shot.delivery);assert.equal(prompt.audio.musicSuggestion,shot.music);
  assert.equal(prompt.executionCompilerVersion,1);assert.equal(prompt.durationSeconds,shot.durationSeconds);
  assert.match(prompt.editorial.execution,/post-production-only/);
  assert.equal(usesSavedCaptionPolicy(COMPILED_ORIGINAL_EXECUTION_POLICY),true);
  assert.equal(usesSavedCaptionPolicy('saved-storyboard-native-v1'),false);
});
