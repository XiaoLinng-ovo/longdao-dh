import { HttpError } from './http.js';
import { isRecordLike } from '../workers/generation-output.js';
import { readExpressionPlan, type ExpressionPlan } from './copywriting-policy.js';
export const creativePolicyVersion=1;
export type CreativeConcept={id:number;angle:string;hook:string;demonstration:string;payoff:string;factIds:number[];expressionPlan?:ExpressionPlan;scores:{hook:number;evidence:number;naturalness:number;feasibility:number;distinctness:number}};
export function selectCreativeConcept(value:unknown,factCount:number) {
  if(!isRecordLike(value)||!Array.isArray(value.concepts)||value.concepts.length!==3)
    throw new HttpError(409,'CREATIVE_CONCEPTS_INVALID','须返回三个简短创意，不以缺失结果继续扩写');
  const seen=new Set<string>();
  const concepts=value.concepts.map((item,index):CreativeConcept=>{
    if(!isRecordLike(item)||!['angle','hook','demonstration','payoff'].every(key=>typeof item[key]==='string'&&item[key].trim().length>0&&item[key].length<=300)||
      !Array.isArray(item.factIds)||!item.factIds.length||item.factIds.some(id=>!Number.isSafeInteger(id)||id<1||id>factCount)||!isRecordLike(item.scores))
      throw new HttpError(409,'CREATIVE_CONCEPTS_INVALID','创意事实或结构不完整');
    const scores=item.scores;
    if(!['hook','evidence','naturalness','feasibility','distinctness'].every(key=>typeof scores[key]==='number'&&scores[key]>=0&&scores[key]<=5))
      throw new HttpError(409,'CREATIVE_CONCEPTS_INVALID','创意评分须在0至5之间');
    const identity=String(item.hook).replace(/[\p{P}\s]/gu,'');
    if(seen.has(identity))throw new HttpError(409,'CREATIVE_CONCEPTS_DUPLICATED','创意开头重复');
    seen.add(identity);
    return{id:index+1,angle:String(item.angle),hook:String(item.hook),demonstration:String(item.demonstration),payoff:String(item.payoff),
      factIds:[...new Set(item.factIds)] as number[],scores:scores as CreativeConcept['scores'],
      ...(readExpressionPlan(item.expressionPlan) ? { expressionPlan: readExpressionPlan(item.expressionPlan) } : {})};
  });
  const eligible=concepts.filter(c=>c.scores.evidence>=4&&c.scores.feasibility>=4&&c.scores.naturalness>=3&&c.scores.hook>=3);
  const ranked=eligible.length?eligible:[...concepts];
  ranked.sort((a,b)=>Object.values(b.scores).reduce((n,s)=>n+s,0)-Object.values(a.scores).reduce((n,s)=>n+s,0)||a.id-b.id);
  return{policyVersion:creativePolicyVersion,concepts,selected:ranked[0],
    warnings:eligible.length?[]:['CREATIVE_CONCEPT_SCORES_LOW'],scoringBasis:'model-assessment-for-ranking-not-admission'};
}
