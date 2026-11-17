import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';

const evidence = fissionImageEvidence([{ bytes: Buffer.from('test image'), mimeType: 'image/jpeg' }]);
const input = {taskId:'t',workspaceId:'w',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{}};
const brief = {name:'条纹毛衣',appearance:'条纹撞色圆领',facts:['绵羊毛'],imageAssetIds:[],prohibitedClaims:''};
const plan = {shots:[{visual:'固定镜头',videoPrompt:'粉色与深棕色条纹，在窗前展示',voiceover:'绵羊毛'}]} as OriginalPlan;
const ok = {approved:true,issues:[]};
const provider = (responses: unknown[], received: AiGenerateInput[] = []): AiProvider => ({
  name:'fixture',capabilities:{taskTypes:['storyboard']},async generate(request){
    received.push(request);
    return {status:'succeeded',outputReferences:{structured:responses.shift()}};
  },
});

test('low impact uncertain visual phrasing is changed locally and must pass another image-based audit', async () => {
  const requests: AiGenerateInput[] = [];
  const adjustment={approved:false,issues:[],visualAdjustments:[{shotIndex:1,field:'videoPrompt',phrase:'粉色与深棕色条纹'}]};
  const audited=await auditFissionFacts(provider([adjustment,ok],requests),input,brief,plan,[],evidence,{allowVisualAdjustment:true});
  assert.equal(audited.shots[0].videoPrompt,'商品外观与参考图保持一致，在窗前展示');
  assert.equal(audited.shots[0].voiceover,plan.shots[0].voiceover);
  assert.equal(plan.shots[0].videoPrompt,'粉色与深棕色条纹，在窗前展示');
  assert.equal(requests.length,2);
  assert.ok(requests.every(request=>request.parameters.visualFrames===evidence.visualFrames));
  await assert.rejects(() => auditFissionFacts(provider([adjustment,{approved:false,issues:['材质未经确认']}]),input,brief,plan,[],evidence,{allowVisualAdjustment:true}),{code:'FISSION_FACT_CHECK_FAILED'});
});

test('claims are blocked and audit cannot silently revise voiceover or manual edits', async () => {
  await assert.rejects(() => auditFissionFacts(provider([{approved:false,issues:['未经确认的价格'],visualAdjustments:[]}]),input,brief,plan,[],evidence,{allowVisualAdjustment:true}),{code:'FISSION_FACT_CHECK_FAILED'});
  for (const field of ['voiceover','videoPrompt']) {
    const outputs=[{approved:false,issues:[],visualAdjustments:[{shotIndex:1,field,phrase:field==='voiceover'?'绵羊毛':'粉色与深棕色条纹'}]},ok];
    await assert.rejects(() => auditFissionFacts(provider(outputs),input,brief,plan,[],evidence,{allowVisualAdjustment:field==='voiceover'}),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
    assert.equal(outputs.length,1);
  }
});

test('missing evidence and an image-incompatible provider never become fact rejections', async () => {
  assert.throws(() => fissionImageEvidence([]),{code:'FISSION_AUDIT_IMAGE_MISSING'});
  const noVision=provider([]);
  noVision.generate=async()=>({status:'failed',metadata:{httpStatus:400,errorMessage:'Model does not support image inputs'}});
  await assert.rejects(() => auditFissionFacts(noVision,input,brief,plan,[],evidence),{code:'FISSION_AUDIT_MODEL_NO_VISION'});
  await assert.rejects(() => auditFissionFacts(provider([{}]),input,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
});
