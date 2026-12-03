import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { compileSavedStoryboard, nativeAudioDirection, COMPILED_ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { originalShotPrompt, originalShotPromptBody } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { compileDirectorShotPlan, type DirectorShotPlan } from '../apps/server/src/infrastructure/director-shot-plan.ts';
import { compileEditedStoryboard } from '../apps/web/src/pages/content-fission/director-shot-editor.ts';
import { storyboardReadingValidation } from '../apps/server/src/infrastructure/storyboard-reading.ts';
const brief = { name: 'Cup', appearance: 'White cup', facts: ['Has a lid'], prohibitedClaims: '', imageAssetIds: [] };
function fixture() {
  const director: DirectorShotPlan = { version:1, durationSeconds:6, purpose:'Show lid',subject:'Cup',setting:'Desk',productEvidenceRefs:[1],
    openingState:'Closed lid', endingState:'Open lid', actionBeats:[{start:0,end:3,action:'Lift cup',endState:'Cup in hand'},{start:3,end:6,action:'Open lid',endState:'Open lid'}],
    cameraPlan:{framing:'close-up',movement:'track',speed:'fast',target:'Lid'},performance:'Confident',voiceover:'看看杯盖',
    delivery:{emotion:'Natural',emphasis:[],pauseAfter:[]},soundDesign:{music:'',effects:[]},editPlan:{transition:'cut',caption:'杯盖'},continuityGroup:'cup' };
  const shots=[1,2].map(index=>({...compileDirectorShotPlan(director,brief.facts).projection,index,shotPlan:structuredClone(director)}));
  const production=originalProductionExample(shots,brief);
  production.storyTimeline.beats.forEach((b,i)=>Object.assign(b,{action:i%2?'Open lid':'Lift cup',visual:i%2?'Open lid':'Lift cup',openingState:i%2?'Cup in hand':'Closed lid',endingState:i%2?'Open lid':'Cup in hand'}));
  return validateOriginalPlan({title:'Cup',creativeConcept:'Demo',adaptationNotes:'New',publishCopy:'',shots,...production},brief);
}
const save=(draft:any,old:any)=>compileSavedStoryboard(compileEditedStoryboard(draft),old) as any;
test('edited actions reach authoritative production beats and preserve anchor, requests and baseline',()=>{
  const old=fixture(), original=JSON.stringify(old), draft=structuredClone(old);
  draft.shots[0].shotPlan!.actionBeats[1]={start:3,end:6,action:'Close lid',endState:'Closed lid'}; draft.shots[0].shotPlan!.endingState='Closed lid';
  const saved=save(draft,old),plan=validateOriginalPlan(saved,brief);
  const prompt=originalShotPromptBody(originalShotPrompt(plan.shots[0],brief,false,nativeAudioDirection(plan,undefined,COMPILED_ORIGINAL_EXECUTION_POLICY)));
  assert.equal((prompt.productionBeats as any[])[1].action,'Close lid'); assert.doesNotMatch(JSON.stringify(prompt),/Open lid/);
  assert.deepEqual(plan.creativeBible,old.creativeBible); assert.deepEqual(plan.shots.map(s=>s.durationSeconds),[6,6]);
  assert.equal(JSON.stringify(old),original); assert.deepEqual(saved.storyboardEditReview,[]);
  assert.equal(plan.continuityContracts![0].outgoingState.actionPhase,'Closed lid');
  assert.deepEqual(save(saved,saved),saved);
});
test('camera-only edits preserve action and voice-only edits leave timeline untouched',()=>{
  const old=fixture(),draft=structuredClone(old);draft.shots[0].shotPlan!.cameraPlan.framing='wide';
  const saved=save(draft,old); assert.equal(saved.storyTimeline.beats[0].camera.framing,'wide');
  assert.equal(saved.storyTimeline.beats[0].action,old.storyTimeline!.beats[0].action);
  const voice=structuredClone(old);voice.shots[0].shotPlan!.voiceover='新的口播';
  assert.deepEqual(save(voice,old).storyTimeline,old.storyTimeline);
});
test('free-form edits save for review, cannot clear pending review by saving again, and beat edits resolve it',()=>{
  const old:any=fixture();old.shots.forEach((s:any)=>delete s.shotPlan);
  const draft=structuredClone(old);draft.shots[0].visual='Close lid';
  const pending=save(draft,old);assert.ok(pending.storyboardEditReview.length);
  assert.throws(()=>validateOriginalPlan(pending,brief),/同步编辑/);
  assert.ok(save({...pending,storyboardEditReview:[]},pending).storyboardEditReview.length);
  const edited=structuredClone(pending);Object.assign(edited.storyTimeline.beats[1],{visual:'Close lid',action:'Close lid',endingState:'Closed lid'});
  const resolved=save(edited,pending);assert.deepEqual(resolved.storyboardEditReview,[]);
  assert.doesNotMatch(JSON.stringify(validateOriginalPlan(resolved,brief).shots[0].productionContext),/Open lid/);
});
test('variants stay isolated and paid compilation without a baseline never rewrites timeline',()=>{
  const old={variants:[fixture(),fixture()]},draft=structuredClone(old);draft.variants[0].shots[0].shotPlan!.cameraPlan.framing='wide';
  const saved=save(draft,old);assert.deepEqual(saved.variants[1],old.variants[1]);
  assert.deepEqual(compileSavedStoryboard(draft).variants[0].storyTimeline,draft.variants[0].storyTimeline);
});
test('cross-clip beats split only edited range with unique IDs and valid fact coverage',()=>{
  const old=fixture();old.storyTimeline!.beats[1].range.endSeconds=7;old.storyTimeline!.beats[2].range.startSeconds=7;
  const draft=structuredClone(old);draft.shots[0].shotPlan!.actionBeats[1].action='Close lid';
  const saved=save(draft,old),plan=validateOriginalPlan(saved,brief);
  assert.equal(new Set(plan.storyTimeline!.beats.map(b=>b.id)).size,plan.storyTimeline!.beats.length);
  assert.equal(plan.storyTimeline!.beats.find(b=>b.range.startSeconds===6)?.action,'Open lid');
});
test('legal fifteen and thirty second clips are not rejected by reading validation',()=>{
  for(const seconds of [15,30])assert.deepEqual(storyboardReadingValidation({shots:[{durationSeconds:seconds,voiceover:'看看杯盖'}]}).issues,[]);
});
test('unfinished structured actions save as drafts and can be completed on the next save',()=>{
  const old=fixture(),draft=structuredClone(old);draft.shots[0].shotPlan!.actionBeats[1].action='';
  const pending=save(draft,old);assert.ok(pending.storyboardEditReview.some((message:string)=>message.startsWith('结构化分镜待完善')));
  const edited=structuredClone(pending);edited.shots[0].shotPlan.actionBeats[1].action='Close lid';
  const result=save(edited,pending);assert.deepEqual(result.storyboardEditReview,[]);
  assert.equal(validateOriginalPlan(result,brief).storyTimeline!.beats[1].action,'Close lid');
});
test('an inherited next opening follows the new ending without changing an explicit opening',()=>{
  const old=fixture();
  old.storyTimeline!.beats[2].openingState='Open lid';old.shots[1].shotPlan!.openingState='Open lid';
  const draft=structuredClone(old);draft.shots[0].shotPlan!.actionBeats[1].endState='Closed lid';
  const saved=save(draft,old);
  assert.equal(saved.shots[0].shotPlan.endingState,'Closed lid');
  assert.equal(saved.storyTimeline.beats[2].openingState,'Closed lid');
  assert.equal(saved.shots[1].shotPlan.openingState,'Closed lid');
  assert.equal(saved.continuityContracts[0].incomingState.actionPhase,'Closed lid');
  const explicit=fixture(),changed=structuredClone(explicit);changed.shots[0].shotPlan!.endingState='Closed lid';
  assert.equal(save(changed,explicit).storyTimeline.beats[2].openingState,explicit.storyTimeline!.beats[2].openingState);
});
test('target-only edits preserve per-beat framing and editing one action preserves other detailed beats',()=>{
  const old=fixture();old.storyTimeline!.beats[0].camera.framing='wide';old.storyTimeline!.beats[1].camera.framing='macro';
  old.storyTimeline!.beats[0].action='Lift cup with right hand and turn toward window';
  const draft=structuredClone(old);draft.shots[0].shotPlan!.cameraPlan.target='Handle';
  draft.shots[0].shotPlan!.actionBeats[1].action='Close lid';
  const saved=save(draft,old);
  assert.equal(saved.storyTimeline.beats[0].action,old.storyTimeline!.beats[0].action);
  assert.deepEqual(saved.storyTimeline.beats.slice(0,2).map((b:any)=>b.camera.framing),['wide','macro']);
  assert.ok(saved.storyTimeline.beats.slice(0,2).every((b:any)=>b.camera.target==='Handle'));
});
test('missing optional continuity fields are filled on edited saves and custom state conflicts remain reviewable',()=>{
  const old=fixture(),draft:any=structuredClone(old);delete draft.continuityContracts;
  draft.shots[0].shotPlan.endingState='Closed lid';
  assert.doesNotThrow(()=>validateOriginalPlan(save(draft,old),brief));
  old.continuityContracts![0].outgoingState.actionPhase='Explicit custom pose';
  const edit=structuredClone(old);edit.shots[0].shotPlan!.endingState='Closed lid';
  const pending=save(edit,old);assert.ok(pending.storyboardEditReview.some((s:string)=>s.startsWith('衔接')));
  assert.equal(pending.continuityContracts[0].outgoingState.actionPhase,'Explicit custom pose');
  const resolved=structuredClone(pending);resolved.continuityContracts[0].outgoingState.actionPhase='Closed lid';
  assert.deepEqual(save(resolved,pending).storyboardEditReview,[]);
});
