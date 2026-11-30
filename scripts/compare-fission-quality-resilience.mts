import { createHash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { decideOutputContent,validateOutputContentReview,type OutputContentReview } from '../apps/server/src/infrastructure/output-content-review.js';
import { validateQualityResilience,type QualityResilienceSnapshot } from '../apps/server/src/infrastructure/quality-resilience.js';
import type { OriginalTimeline } from '../apps/server/src/infrastructure/original-renderer.js';

type Source={sourceId:string;mediaSha256:string;policy:QualityResilienceSnapshot;variantIndex:number;
  reviews:OutputContentReview[]|null;assessment?:{verdict:'acceptable'|'unacceptable';evidenceSha256:string}};
type ComparisonInput={version:1;cohortSha256:string;sources:Source[]};
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

/** Replays identical observations, not new model calls or an independent judgment of the video. */
export function compareQualityResilience(input:ComparisonInput){
  if(input?.version!==1||!sha(input.cohortSha256)||!Array.isArray(input.sources)||!input.sources.length||input.sources.length>1000)throw new Error('COMPARISON_INPUT_INVALID');
  const seen=new Set<string>(),seenMedia=new Set<string>();
  const sources=input.sources.map(source=>{
    if(!source||typeof source.sourceId!=='string'||!source.sourceId.trim()||seen.has(source.sourceId)||!sha(source.mediaSha256)||seenMedia.has(source.mediaSha256))throw new Error('COMPARISON_SOURCE_INVALID');
    seen.add(source.sourceId);seenMedia.add(source.mediaSha256);
    const policy=validateQualityResilience(source.policy as unknown as Record<string,unknown>);
    const variant=policy?.qualityRequirements.variants.find(item=>item.variantIndex===source.variantIndex);
    if(!variant)throw new Error('COMPARISON_CONTRACT_INVALID');
    if(source.assessment&&(!['acceptable','unacceptable'].includes(source.assessment.verdict)||!sha(source.assessment.evidenceSha256)))throw new Error('COMPARISON_ASSESSMENT_INVALID');
    const base={sourceId:source.sourceId,mediaSha256:source.mediaSha256,assessment:source.assessment??null};
    if(source.reviews===null)return {...base,strict:'unassessed' as const,resilient:'unassessed' as const};
    if(!Array.isArray(source.reviews)||!source.reviews.length||source.reviews.length>15)throw new Error('COMPARISON_REVIEWS_INVALID');
    const reviews=source.reviews.map(review=>{
      if(!review||!Array.isArray(review.shots)||!review.shots.length||review.shots.length>3)throw new Error('COMPARISON_REVIEWS_INVALID');
      // Validation needs only shot identity; no timestamps are synthesized as media evidence.
      const timeline=review.shots.map(shot=>({index:shot.shotIndex})) as OriginalTimeline[];
      const frames=review.shots.flatMap(shot=>[0,1,2].map(index=>({id:'shot-'+shot.shotIndex+'-frame-'+index,shotIndex:shot.shotIndex})));
      return validateOutputContentReview(review,timeline,frames);
    });
    return {...base,strict:decideOutputContent(reviews).decision,resilient:decideOutputContent(reviews,variant.shots).decision};
  });
  const observed=sources.filter(source=>source.strict!=='unassessed');
  const assessed=observed.filter(source=>source.assessment!==null);
  const acceptable=assessed.filter(source=>source.assessment?.verdict==='acceptable');
  const unacceptable=assessed.filter(source=>source.assessment?.verdict==='unacceptable');
  const summarize=(key:'strict'|'resilient')=>{
    const blocked=observed.filter(source=>source[key]==='insufficient').length;
    const falseBlocks=acceptable.filter(source=>source[key]==='insufficient').length;
    const falseDeliveries=unacceptable.filter(source=>source[key]!=='insufficient').length;
    return {observed:observed.length,deliverable:observed.length-blocked,blocked,falseBlocks,falseDeliveries,
      acceptableAssessed:acceptable.length,unacceptableAssessed:unacceptable.length,
      falseBlockRate:acceptable.length?falseBlocks/acceptable.length:null,falseDeliveryRate:unacceptable.length?falseDeliveries/unacceptable.length:null};
  };
  return {version:1,kind:'same-observations-policy-comparison',cohortSha256:input.cohortSha256,
    inputSha256:createHash('sha256').update(JSON.stringify(input)).digest('hex'),productionApproval:false,
    total:sources.length,missingObservations:sources.length-observed.length,missingAssessments:sources.length-assessed.length,
    strict:summarize('strict'),resilient:summarize('resilient'),sources,
    limitations:['No model calls or supplemental evidence are executed.','Assessment authenticity and cohort coverage require independent verification.','This is not a new-versus-old video blind evaluation or production approval.']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [input,output,...extra]=process.argv.slice(2);
    if(!input||!output||extra.length)throw new Error('USE_INPUT_JSON_OUTPUT_JSON');
    const result=compareQualityResilience(JSON.parse(await readFile(input,'utf8')));
    await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({total:result.total,missingObservations:result.missingObservations,missingAssessments:result.missingAssessments,productionApproval:false}));
  }catch(error){console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}
}
