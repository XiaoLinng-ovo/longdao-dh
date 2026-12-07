import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectCreativeConcept } from '../apps/server/src/infrastructure/creative-screening.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
const storyboard = (parameters: Record<string, unknown>) => { const result = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput; delete result.adaptation; return result; };

const concepts=[0,1,2].map(i=>({angle:'角度'+i,hook:'开场'+i,demonstration:'实物展示',payoff:'看清细节',factIds:[1],
  scores:{hook:3+i,evidence:4,naturalness:4,feasibility:4,distinctness:4}}));
test('concept selection enforces evidence, bounded scores, distinct hooks and fact IDs',()=>{
  assert.equal(selectCreativeConcept({concepts},1).selected.id,3);
  for(const invalid of [{concepts:[]},{concepts:concepts.map(c=>({...c,factIds:[2]}))},
    {concepts:concepts.map(c=>({...c,hook:'重复'}))}])assert.throws(()=>selectCreativeConcept(invalid,1));
  const low=selectCreativeConcept({concepts:concepts.map(c=>({...c,scores:{...c.scores,evidence:2}}))},1);
  assert.equal(low.selected.id,3);assert.deepEqual(low.warnings,['CREATIVE_CONCEPT_SCORES_LOW']);
});
test('unusable saved creative screening falls back to direct script creation without repeating idea calls',async()=>{
  const parameters={creativePolicyVersion:1,productBrief:{name:'杯子',facts:['500ml'],appearance:'白色',prohibitedClaims:'',imageAssetIds:[]},
    creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解',reusableTechniques:['特写'],avoidCopying:['原台词']},durationSeconds:5};
  const input={workspaceId:'workspace',taskId:'task',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters};
  for(const invalid of [{},{concepts:concepts.map(c=>({...c,factIds:[99]}))}]){
    let ideas=0,scripts=0,saved:unknown;
    const provider={name:'fixture',capabilities:{taskTypes:['storyboard','creative-screening']},generate:async request=>{
      if(request.taskType==='creative-screening'){ideas++;return{status:'succeeded' as const,outputReferences:{structured:invalid}};}
      scripts++;const prompt=JSON.parse(request.parameters.userPrompt);
      assert.equal(prompt.selectedConcept,undefined);assert.deepEqual(prompt.product.facts,[{id:1,fact:'500ml'}]);
      assert.deepEqual(prompt.conceptWarnings,['CREATIVE_CONCEPTS_INVALID']);
      return{status:'succeeded' as const,outputReferences:{structured:storyboard(parameters)}};
    }};
    const result=await generateOriginalPlans(provider,input,1,[],undefined,undefined,undefined,undefined,undefined,{save:async value=>{saved=value;}});
    assert.deepEqual(result.metadata?.creativeWarnings,['CREATIVE_CONCEPTS_INVALID']);
    await generateOriginalPlans(provider,input,1,[],undefined,undefined,undefined,undefined,undefined,{saved,save:async()=>assert.fail('must reuse invalid screening instead of repeating it')});
    assert.equal(ideas,1);assert.equal(scripts,2);
  }
});
test('new creative policy generates three short ideas once then expands only the saved winner',async()=>{
  const parameters={creativePolicyVersion:1,productBrief:{name:'杯子',facts:['500ml'],appearance:'白色',prohibitedClaims:'',imageAssetIds:[]},
    creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解',reusableTechniques:['特写'],avoidCopying:['原台词']},durationSeconds:5};
  const input={workspaceId:'workspace',taskId:'task',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters};
  let ideas=0,scripts=0,saved:unknown;
  const provider={name:'fixture',capabilities:{taskTypes:['storyboard','creative-screening']},generate:async request=>{
    const data=JSON.parse(request.parameters.userPrompt);
    assert.deepEqual(data.generationRequirements.requirements,['防臭、舒适、透气、不掉跟']);
    assert.equal(data.generationRequirements.verifiedProductFacts,false);
    assert.deepEqual(data.product.facts,[{id:1,fact:'500ml'}]);
    if(request.taskType==='creative-screening')assert.match(request.parameters.systemPrompt,/不按字面相等/);
    if(request.taskType==='creative-screening'){ideas++;return{status:'succeeded' as const,outputReferences:{structured:{concepts}}};}
    scripts++;assert.equal(JSON.parse(request.parameters.userPrompt).selectedConcept.id,3);
    return{status:'succeeded' as const,outputReferences:{structured:storyboard(parameters)}};
  }};
  const requiredInput={...input,parameters:{...parameters,requiredFacts:['防臭、舒适、透气、不掉跟']}};
  await generateOriginalPlans(provider,requiredInput,1,[],undefined,undefined,undefined,undefined,undefined,{save:async value=>{saved=value;}});
  assert.equal(ideas,1);assert.equal(scripts,1);
  await generateOriginalPlans(provider,requiredInput,1,[],undefined,undefined,undefined,undefined,undefined,{saved,save:async()=>assert.fail('must reuse')});
  assert.equal(ideas,1);assert.equal(scripts,2);
});
