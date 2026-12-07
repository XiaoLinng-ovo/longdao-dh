import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benefitReviewWarnings, benefitImprovementPrefix } from '../apps/server/src/infrastructure/required-benefit-review.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { validateOriginalPlan, originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';

const brief={name:'连帽外套',appearance:'连帽外套',facts:['加绒加厚'],imageAssetIds:[],prohibitedClaims:''};
const method={hookPattern:'展示',pacing:'自然',demonstration:'内里',conversion:'收束',reusableTechniques:['特写'],avoidCopying:['原台词']};
const input={taskId:'t',workspaceId:'w',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters:{productBrief:brief,creativeMethod:method,durationSeconds:5,requiredFacts:['保暖']}};
const evidence=fissionImageEvidence([{bytes:Buffer.from('fixture'),mimeType:'image/jpeg'}]);
const draft=(voiceover='加绒加厚，内外都有看点')=>{
  const shots=[{index:1,durationSeconds:5,visual:'展示衣服内里',videoPrompt:'同一外套展示内里',voiceover,sellingPoint:'保暖',factIds:[1]}];
  return validateOriginalPlan({title:'外套展示',creativeConcept:'展示内里',adaptationNotes:'独立创作',shots,...originalProductionExample(shots,brief)},brief);
};
const review=(quote:string,coverage='explicit',highlighted=true)=>[{requirementIndex:1,coverage,highlighted,reason:coverage==='explicit'?'口播清楚表达穿着暖和':'只有加绒加厚特征，需明确表达保暖利益',evidence:[{shotIndex:1,field:'voiceover',quote}]}];
const success=(structured:unknown)=>({status:'succeeded' as const,outputReferences:{structured}});
const provider=(generate:any)=>({name:'fixture',capabilities:{taskTypes:['storyboard']},generate});

test('feature-only screenshot wording is weak, not explicit benefit coverage',()=>{
  const plan=draft();
  assert.equal(benefitReviewWarnings(review(plan.shots[0].voiceover,'implicit',false),['保暖'],plan).length,1);
  assert.match(benefitReviewWarnings(review(plan.shots[0].voiceover,'implicit',false),['保暖'],plan)[0],/只有加绒加厚/);
  const prompt=originalPrompt('storyboard',input.parameters);
  assert.match(prompt.userPrompt,/加绒加厚不能自动代替保暖/);
  assert.match(prompt.userPrompt,/不要求原词命中/);
});

test('synonyms, translated benefits and subtitles do not require literal keyword matching',()=>{
  for(const words of ['穿着暖和，里面也有看点','Warm on the inside']) {
    const plan=draft(words);
    assert.deepEqual(benefitReviewWarnings(review(words),['保暖'],plan),[]);
    const subtitles=review(words);subtitles[0].evidence[0].field='subtitle';
    plan.shots[0].subtitle=words;plan.shots[0].voiceover='';
    assert.deepEqual(benefitReviewWarnings(subtitles,['保暖'],plan),[]);
  }
});

test('review evidence must quote actual visible script fields rather than metadata or invented lines',()=>{
  const plan=draft();
  for(const invalid of [review('保暖'),review('不存在'),[{...review('保暖')[0],evidence:[{shotIndex:1,field:'sellingPoint',quote:'保暖'}]}],[],null]) {
    assert.match(benefitReviewWarnings(invalid,['保暖'],plan)[0],/^卖点核对提示/);
  }
  assert.match(benefitReviewWarnings(undefined,['保暖'],plan)[0],/^卖点核对提示/);
  assert.deepEqual(benefitReviewWarnings(null,[],plan),[]);
});

test('benefit evidence tolerates newline conventions but remains scoped to the indicated shot and field',()=>{
  const plan=draft();
  plan.shots[0].voiceover='warm\r\ninside';
  plan.shots[0].subtitle='subtitle only';
  assert.deepEqual(benefitReviewWarnings(review('warm\ninside'),['保暖'],plan),[]);
  for(const quote of ['warminside','subtitle only','invented']) {
    assert.match(benefitReviewWarnings(review(quote),['保暖'],plan)[0],/^卖点核对提示/);
  }
});

test('combined requirements are reviewed as a whole with no destructive splitting or metadata matches',()=>{
  const plan=draft('透气又舒服');
  const partial=review('透气又舒服','implicit',false);partial[0].reason='未落实不掉跟';
  const warnings=benefitReviewWarnings(partial,['透气、舒适、不掉跟'],plan);
  assert.match(warnings[0],/透气、舒适、不掉跟/);
  assert.match(warnings[0],/未落实不掉跟/);
});

test('audit supplies grounded benefit review and never turns weak emphasis into factual rejection',async()=>{
  const plan=draft();let request:any;
  const audited=await auditFissionFacts(provider(async(value:any)=>{request=value;return success({approved:true,issues:[],requiredBenefitReview:review(plan.shots[0].voiceover,'implicit',false)});}),input,brief,plan,['保暖'],evidence);
  assert.match(request.parameters.systemPrompt,/requiredBenefitReview/);
  assert.match(audited.claimWarnings![0],/^卖点强化建议/);
  assert.deepEqual(audited.shots,plan.shots);
  assert.equal(plan.claimWarnings,undefined);
});

test('weak benefit is rewritten before checkpoint, preserving budget and creative constraints',async()=>{
  let calls=0;const requests:any[]=[];const saved:any[]=[];
  const creator=provider(async(request:any)=>{requests.push(JSON.parse(request.parameters.userPrompt));return success(draft(++calls===1?'加绒加厚，内外都有看点':'穿着暖和，里面也有看点'));});
  const audit=async(value:any)=>auditFissionFacts(provider(async()=>success({approved:true,issues:[],requiredBenefitReview:review(value.shots[0].voiceover,calls===1?'implicit':'explicit',calls!==1)})),input,brief,value,['保暖'],evidence);
  const result=await generateOriginalPlans(creator as any,{...input,parameters:{...input.parameters,creativeInstructions:{system:'',user:'固定机位，自然节奏'}}},1,[],undefined,async value=>{saved.push(value);},audit);
  assert.equal(calls,2);
  assert.match(requests[1].validationFeedback,/只有加绒加厚/);
  assert.match(requests[1].validationFeedback,/连续性和总时长/);
  assert.match(requests[1].creativeInstructions.user,/固定机位/);
  assert.equal((result.outputReferences!.structured as any).shots[0].voiceover,'穿着暖和，里面也有看点');
  assert.equal(saved.length,1);
  assert.equal(saved[0][0].shots[0].durationSeconds,5);
});

test('bounded weak-benefit optimization retains a usable draft instead of blocking generation',async()=>{
  let calls=0;
  const creator=provider(async()=>{calls++;return success(draft());});
  const audit=async(value:any)=>({...value,claimWarnings:[benefitImprovementPrefix+'保暖表达偏弱']});
  const result=await generateOriginalPlans(creator as any,input,1,[],undefined,undefined,audit);
  assert.equal(calls,3);assert.equal(result.status,'succeeded');
  assert.match((result.outputReferences!.structured as any).claimWarnings[0],/保暖表达偏弱/);
  assert.ok((result.metadata!.creativeWarnings as string[]).some(text=>text.includes('卖点表达仍有强化建议')));
});

test('invalid final optimization retains only an earlier audited draft; ordinary evidence reminders do not trigger rewriting',async()=>{
  let calls=0;
  const creator=provider(async()=>success(++calls===1?draft():{title:'invalid'}));
  const result=await generateOriginalPlans(creator as any,input,1,[],undefined,undefined,async(value:any)=>({...value,claimWarnings:[benefitImprovementPrefix+'保暖表达偏弱']}));
  assert.equal(calls,3);assert.equal(result.status,'succeeded');
  calls=0;
  await generateOriginalPlans(provider(async()=>{calls++;return success(draft('穿着暖和'));}) as any,input,1,[],undefined,undefined,async(value:any)=>({...value,claimWarnings:['保暖缺少资料，可补充核实']}));
  assert.equal(calls,1);
});

test('pending approved weak draft uses the same bounded repair path and clears only its pending checkpoint',async()=>{
  let calls=0,cleared=0;
  const creator=provider(async()=>{calls++;return success(draft('穿着暖和'));});
  const audit=async(value:any)=>({...value,...(value.shots[0].voiceover.includes('暖和')?{}:{claimWarnings:[benefitImprovementPrefix+'需表达保暖']})});
  const result=await generateOriginalPlans(creator as any,input,1,[],undefined,undefined,audit,draft(),async()=>{cleared++;});
  assert.equal(calls,1);assert.equal(cleared,1);
  assert.equal((result.outputReferences!.structured as any).shots[0].voiceover,'穿着暖和');
});

test('saved confirmed versions are not rewritten to apply a new advisory policy',async()=>{
  let calls=0;const saved=draft();
  const result=await generateOriginalPlans(provider(async()=>{calls++;throw Error('no request');}) as any,input,1,[saved]);
  assert.equal(calls,0);assert.deepEqual(result.outputReferences!.structured,saved);
});

test('unavailable audit after weak draft does not masquerade as successful benefit optimization',async()=>{
  let audits=0;
  await assert.rejects(()=>generateOriginalPlans(provider(async()=>success(draft())) as any,input,1,[],undefined,undefined,async(value:any)=>{
    if(++audits===1)return {...value,claimWarnings:[benefitImprovementPrefix+'需表达保暖']};
    throw Object.assign(Error('审核不可用'),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  assert.equal(audits,2);
});
