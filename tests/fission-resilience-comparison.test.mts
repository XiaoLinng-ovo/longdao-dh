import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compareQualityResilience } from '../scripts/compare-fission-quality-resilience.mts';
import { captureQualityResilience } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { outputReviewDimensions,type OutputContentReview } from '../apps/server/src/infrastructure/output-content-review.ts';
const policy=captureQualityResilience([{shots:[{index:1}]}],1);
function source(id:string,dimension='pace',status='uncertain'){
  const checks=Object.fromEntries(outputReviewDimensions.map(key=>[key,{status:key===dimension?status:'passed',reason:'Test fixture, not real evidence',evidenceFrameIds:['shot-1-frame-0','shot-1-frame-1']}]));
  return {sourceId:id,mediaSha256:createHash('sha256').update(id).digest('hex'),policy,variantIndex:1,reviews:[{version:1,shots:[{shotIndex:1,checks}]}] as OutputContentReview[],assessment:{verdict:'acceptable' as const,evidenceSha256:'b'.repeat(64)}};
}
test('same observations expose optional pace false blocks while retaining mandatory uncertainty and complete denominators',()=>{
  const input={version:1 as const,cohortSha256:'c'.repeat(64),sources:[source('pace'),source('identity','productIdentity'),{...source('missing'),reviews:null,assessment:undefined},{...source('unacceptable','geometry','failed'),assessment:{verdict:'unacceptable' as const,evidenceSha256:'d'.repeat(64)}}]};
  const report=compareQualityResilience(input);
  assert.equal(report.total,4);assert.equal(report.missingObservations,1);assert.equal(report.missingAssessments,1);
  assert.equal(report.strict.falseBlocks,2);assert.equal(report.resilient.falseBlocks,1);assert.equal(report.resilient.falseDeliveries,0);
  assert.equal(report.resilient.acceptableAssessed,2);assert.equal(report.resilient.falseBlockRate,.5);assert.equal(report.productionApproval,false);
  assert.equal(input.sources[0].reviews![0].shots[0].checks.pace.status,'uncertain');
});
test('comparison rejects duplicate identities, altered requirements, unsupported frame evidence and unbound assessments',()=>{
  const value=source('one'),input={version:1 as const,cohortSha256:'c'.repeat(64),sources:[value]};
  assert.throws(()=>compareQualityResilience({...input,sources:[value,value]}));
  assert.throws(()=>compareQualityResilience({...input,sources:[value,{...value,sourceId:'another-id'}]}));
  assert.throws(()=>compareQualityResilience({...input,sources:[{...value,policy:{...policy,qualityRequirementsSha256:'f'.repeat(64)}}]}));
  assert.throws(()=>compareQualityResilience({...input,sources:[{...value,assessment:{verdict:'acceptable',evidenceSha256:'missing'}}]}));
  const altered=structuredClone(input);altered.sources[0].reviews![0].shots[0].checks.productIdentity.evidenceFrameIds=['shot-1-supplement-0'];
  assert.throws(()=>compareQualityResilience(altered));
});
