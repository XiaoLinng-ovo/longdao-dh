import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storyboardReadingValidation } from '../apps/server/src/infrastructure/storyboard-reading.ts';
import { validateStoryboardText } from '../apps/web/src/services/storyboard-validation.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';

test('effective policy returns every field and variant issue and matches live client counts',()=>{
  const output={variants:[{adaptation:{strategyVersion:1},shots:[{durationSeconds:5,voiceover:'字'.repeat(30),subtitle:'字'.repeat(29)}]},
    {adaptation:{strategyVersion:1},shots:[{durationSeconds:8,voiceover:'字'.repeat(41),subtitle:'短字幕'}]}]};
  const validation=storyboardReadingValidation(output);
  assert.equal(validation.issues.length,3);
  assert.deepEqual(validation.issues.map(issue=>[issue.variantIndex,issue.field,issue.actual,issue.limit]),[[0,'voiceover',30,25],[0,'subtitle',29,25],[1,'voiceover',41,40]]);
  assert.deepEqual(validation.constraints.map(shot=>[shot.fields[0].recommended,shot.fields[0].limit]),[[20,25],[32,40]]);
  assert.deepEqual(validateStoryboardText(output,validation).map(({message,...issue})=>issue),validation.issues.map(({message,...issue})=>issue));
  output.variants[0].shots[0].voiceover='短口播';
  assert.equal(validateStoryboardText(output,validation).length,2,'live input replaces stale server reading errors');
});

test('Unicode, punctuation, mixed letters, digits and whitespace follow the same counting policy',()=>{
  const output={adaptation:{},shots:[{durationSeconds:5,voiceover:'字'.repeat(22)+' 😀A1， \n',subtitle:''}]};
  const validation=storyboardReadingValidation(output);
  assert.equal(validation.issues[0].actual,26);
  assert.equal(validateStoryboardText(output,validation)[0].actual,26);
});

test('English uses word constraints; legacy scripts retain their previous acceptance limits',()=>{
  const settings={...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),language:'en-US',voiceover:false};
  const voiceover=Array.from({length:13},()=> 'word').join(' ');
  const adapted={adaptation:{},shots:[{durationSeconds:5,voiceover,subtitle:voiceover}]};
  const validation=storyboardReadingValidation(adapted,settings);
  assert.equal(validation.constraints[0].fields[0].limit,12);
  assert.equal(validation.issues.length,2);
  assert.equal(validateStoryboardText(adapted,validation).length,2);
  const legacy=storyboardReadingValidation({shots:[{durationSeconds:5,voiceover:'字'.repeat(30),subtitle:'字'.repeat(100)}]});
  assert.equal(legacy.issues.length,0);
  assert.equal(legacy.constraints[0].policyVersion,'legacy-v1');
  assert.equal(legacy.constraints[0].fields.length,1);
  assert.equal(legacy.constraints[0].fields[0].limit,30);
  assert.equal(storyboardReadingValidation({shots:[{durationSeconds:5,voiceover}]},settings).issues.length,0);
});

test('invalid durations return an actionable structured issue without an invalid numeric constraint',()=>{
  const validation=storyboardReadingValidation({variants:[{shots:[{durationSeconds:'5 秒',voiceover:'口播'}]},{shots:[{durationSeconds:0,voiceover:'口播'}]}]});
  assert.equal(validation.issues.length,2);
  assert.equal(validation.constraints.length,0);
  assert.equal(validation.issues[0].field,'durationSeconds');
});
