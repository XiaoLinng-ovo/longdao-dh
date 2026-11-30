import { createHash } from 'node:crypto';

type Outcome='qualified'|'skipped'|'failed'|'unknown';
type Run={analysis:Outcome;delivery:Outcome;transcript:string|null;elapsedMs:number|null;
  corrections:{adopted:boolean;correct:boolean|null}[];charges:{amount:string|null;currency:string|null}[];costComplete:boolean;criticalFactViolations:number|null};
type Preference='baseline'|'optimized'|'tie'|'unassessed';
export const entityKinds=['brand','number','negation','specification'] as const;
export const blindDimensionNames=['hook','benefitConnection','spokenNaturalness','demonstration','cameraExecution','rhythm','productConsistency'] as const;
type EntityKind=typeof entityKinds[number];
type EntityAssessment='correct'|'incorrect'|'unassessed';
export type EntityAnnotation={kind:EntityKind;start:number;end:number;baseline:EntityAssessment;optimized:EntityAssessment};
type SampleV1={id:string;sourceSha256:string;durationSeconds:number;normalMaterial:boolean;tags:string[];
  expectedTranscript:string|null;baseline:Run;optimized:Run;blindPreference:Preference};
type SampleV2=SampleV1&{entityAnnotations:EntityAnnotation[];blindDimensions:Record<typeof blindDimensionNames[number],Preference>};
type Sample=SampleV1|SampleV2;
type CorpusBase={cohortId:string;authorizationRef:string;kind:'authorized-real'|'synthetic';frozenAt:string;baselineVersion:string;optimizedVersion:string};
export type EvaluationCorpus=CorpusBase&({version:1;samples:SampleV1[]}|{version:2;samples:SampleV2[]});
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const invalid=():never=>{throw new Error('FISSION_EVALUATION_INPUT_INVALID');};
const text=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max;
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(key=>keys.includes(key))&&keys.every(key=>Object.hasOwn(v,key));
const outcomes=['qualified','skipped','failed','unknown'];
const preferences=['baseline','optimized','tie','unassessed'];
export function validateEvaluationCorpus(value:unknown):EvaluationCorpus{
  if(!record(value)||!exact(value,['version','cohortId','authorizationRef','kind','frozenAt','baselineVersion','optimizedVersion','samples'])||![1,2].includes(Number(value.version))||typeof value.version!=='number'||
    !text(value.cohortId,120)||!String(value.cohortId).trim()||!text(value.authorizationRef,500)||!String(value.authorizationRef).trim()||
    !['authorized-real','synthetic'].includes(String(value.kind))||typeof value.frozenAt!=='string'||!Number.isFinite(Date.parse(value.frozenAt))||
    !text(value.baselineVersion,200)||!String(value.baselineVersion).trim()||!text(value.optimizedVersion,200)||!String(value.optimizedVersion).trim()||
    !Array.isArray(value.samples)||!value.samples.length||value.samples.length>1000)return invalid();
  const ids=new Set<string>(),sources=new Set<string>();let characterBudget=0,entityBudget=0;
  const run=(v:unknown):Run=>{
    if(!record(v)||!exact(v,['analysis','delivery','transcript','elapsedMs','corrections','charges','costComplete','criticalFactViolations'])||!outcomes.includes(String(v.analysis))||!outcomes.includes(String(v.delivery))||
      (v.transcript!==null&&!text(v.transcript,40000))||(v.elapsedMs!==null&&(typeof v.elapsedMs!=='number'||!Number.isFinite(v.elapsedMs)||v.elapsedMs<0||v.elapsedMs>86400000))||
      typeof v.costComplete!=='boolean'||!Array.isArray(v.corrections)||v.corrections.length>1200||!Array.isArray(v.charges)||v.charges.length>500||
      (v.delivery==='qualified'&&v.analysis!=='qualified')||(v.criticalFactViolations!==null&&(!Number.isInteger(v.criticalFactViolations)||Number(v.criticalFactViolations)<0||Number(v.criticalFactViolations)>1000)))return invalid();
    characterBudget+=typeof v.transcript==='string'?v.transcript.length:0;
    for(const correction of v.corrections)if(!record(correction)||!exact(correction,['adopted','correct'])||typeof correction.adopted!=='boolean'||(correction.correct!==null&&typeof correction.correct!=='boolean'))return invalid();
    for(const charge of v.charges)if(!record(charge)||!exact(charge,['amount','currency'])||
      (charge.amount!==null&&(typeof charge.amount!=='string'||!/^\d{1,12}(?:\.\d{1,6})?$/.test(charge.amount)))||
      (charge.currency!==null&&(typeof charge.currency!=='string'||! /^[A-Z]{3}$/.test(charge.currency)))||
      (charge.amount!==null&&charge.currency===null))return invalid();
    if(v.costComplete&&v.charges.some(c=>c.amount===null||c.currency===null))return invalid();
    return v as unknown as Run;
  };
  for(const sample of value.samples){
    if(!record(sample)||!exact(sample,['id','sourceSha256','durationSeconds','normalMaterial','tags','expectedTranscript','baseline','optimized','blindPreference',...(value.version===2?['entityAnnotations','blindDimensions']:[])])||
      typeof sample.id!=='string'||!sample.id.trim()||sample.id.length>120||ids.has(sample.id)||typeof sample.sourceSha256!=='string'||! /^[a-f0-9]{64}$/.test(sample.sourceSha256)||sources.has(sample.sourceSha256)||
      typeof sample.durationSeconds!=='number'||!Number.isFinite(sample.durationSeconds)||sample.durationSeconds<=0||sample.durationSeconds>600||typeof sample.normalMaterial!=='boolean'||
      !Array.isArray(sample.tags)||sample.tags.length>20||sample.tags.some(tag=>typeof tag!=='string'||!tag.trim()||tag.length>80)||new Set(sample.tags).size!==sample.tags.length||
      (sample.expectedTranscript!==null&&!text(sample.expectedTranscript,40000))||!preferences.includes(String(sample.blindPreference)))return invalid();
    ids.add(sample.id);sources.add(sample.sourceSha256);characterBudget+=typeof sample.expectedTranscript==='string'?sample.expectedTranscript.length:0;
    const baseline=run(sample.baseline),optimized=run(sample.optimized);
    if(sample.blindPreference!=='unassessed'&&(baseline.delivery!=='qualified'||optimized.delivery!=='qualified'))return invalid();
    if(value.version===2){
      if(!Array.isArray(sample.entityAnnotations)||sample.entityAnnotations.length>300||!record(sample.blindDimensions)||!exact(sample.blindDimensions,[...blindDimensionNames]))return invalid();
      entityBudget+=sample.entityAnnotations.length;if(entityBudget>20000)return invalid();
      const characters=typeof sample.expectedTranscript==='string'?Array.from(sample.expectedTranscript):[];
      const annotated=new Set<string>();
      for(const entity of sample.entityAnnotations){
        if(!record(entity)||!exact(entity,['kind','start','end','baseline','optimized'])||!(entityKinds as readonly unknown[]).includes(entity.kind)||
          !Number.isInteger(entity.start)||!Number.isInteger(entity.end)||Number(entity.start)<0||Number(entity.end)<=Number(entity.start)||Number(entity.end)>characters.length||
          !characters.slice(Number(entity.start),Number(entity.end)).join('').trim()||
          !['correct','incorrect','unassessed'].includes(String(entity.baseline))||!['correct','incorrect','unassessed'].includes(String(entity.optimized)))return invalid();
        const key=JSON.stringify([entity.kind,entity.start,entity.end]);if(annotated.has(key))return invalid();annotated.add(key);
        for(const [name,result] of [['baseline',baseline],['optimized',optimized]] as const)
          if(entity[name]==='correct'&&!result.transcript?.trim())return invalid();
      }
      for(const kind of entityKinds){
        const spans=sample.entityAnnotations.filter(entity=>entity.kind===kind).sort((a,b)=>a.start-b.start);
        if(spans.some((span,index)=>index>0&&span.start<spans[index-1].end))return invalid();
      }
      for(const name of blindDimensionNames){
        const preference=sample.blindDimensions[name];
        if(!preferences.includes(String(preference))||(preference!=='unassessed'&&(baseline.delivery!=='qualified'||optimized.delivery!=='qualified')))return invalid();
      }
    }
  }
  if(characterBudget>2000000)return invalid();
  return structuredClone(value) as EvaluationCorpus;
}

const normalize=(v:string)=>Array.from(v.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'').toLowerCase());
// Exact distance with linear memory; oversized comparisons stop instead of truncating speech.
function trimShared(left:string[],right:string[]){
  let prefix=0;while(prefix<left.length&&prefix<right.length&&left[prefix]===right[prefix])prefix++;
  left=left.slice(prefix);right=right.slice(prefix);
  while(left.length&&right.length&&left.at(-1)===right.at(-1)){left.pop();right.pop();}
  return [left,right];
}
function edits(left:string[],right:string[]){
  if(!left.length||!right.length)return Math.max(left.length,right.length);
  const row=Array.from({length:right.length+1},(_,i)=>i);
  for(let i=1;i<=left.length;i++){
    let diagonal=row[0];row[0]=i;
    for(let j=1;j<=right.length;j++){const previous=row[j];row[j]=Math.min(row[j]+1,row[j-1]+1,diagonal+Number(left[i-1]!==right[j-1]));diagonal=previous;}
  }
  return row[right.length];
}
const rate=(part:number,total:number)=>total?part/total:null;
function proportionEvidence(successes:number,failures:number,unassessed=0){
  const assessed=successes+failures,total=assessed+unassessed;
  let interval:null|{lower:number;upper:number}=null;
  if(assessed){
    const z=1.959963984540054,p=successes/assessed,z2=z*z,denominator=1+z2/assessed;
    const center=(p+z2/(2*assessed))/denominator;
    const radius=z*Math.sqrt(p*(1-p)/assessed+z2/(4*assessed*assessed))/denominator;
    interval={lower:successes?Math.max(0,center-radius):0,upper:failures?Math.min(1,center+radius):1};
  }
  return {successes,failures,unassessed,assessed,total,assessedRate:rate(successes,assessed),
    fullCohortBounds:total?{lower:successes/total,upper:(successes+unassessed)/total}:null,
    interval:{method:'wilson-score' as const,confidenceLevel:.95,population:'assessed-source-outcomes' as const,bounds:interval}};
}
const count=(runs:Run[],key:'analysis'|'delivery')=>Object.fromEntries(outcomes.map(outcome=>[outcome,runs.filter(run=>run[key]===outcome).length]));
const quantile=(values:number[],q:number)=>values.length?[...values].sort((a,b)=>a-b)[Math.ceil(values.length*q)-1]:null;
const micros=(amount:string)=>{const [whole,fraction='']=amount.split('.');return BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));};
const money=(amount:bigint)=>(amount/1000000n).toString()+'.'+(amount%1000000n).toString().padStart(6,'0');

export function evaluateFissionQuality(value:unknown){
  const corpus=validateEvaluationCorpus(value),samples=corpus.samples;
  const isV2=(sample:Sample):sample is SampleV2=>'entityAnnotations' in sample;
  let work=0;const comparisons:{key:string;referenceCharacters:number;left:string[];right:string[]}[]=[];
  for(const sample of samples)if(sample.expectedTranscript!==null)for(const name of ['baseline','optimized'] as const){
    if(sample[name].transcript!==null){
      const reference=normalize(sample.expectedTranscript),actual=normalize(sample[name].transcript!);
      const [left,right]=trimShared(reference,actual);work+=left.length*right.length;
      comparisons.push({key:JSON.stringify([sample.id,name]),referenceCharacters:reference.length,left,right});
    }
  }
  if(work>20000000)throw new Error('FISSION_EVALUATION_DISTANCE_BUDGET_EXCEEDED');
  const distances=new Map(comparisons.map(c=>[c.key,{characters:c.referenceCharacters,errors:edits(c.left,c.right)}]));
  const aggregate=(name:'baseline'|'optimized',subset:Sample[]=samples)=>{
    const runs=subset.map(sample=>sample[name]),analysis=count(runs,'analysis'),delivery=count(runs,'delivery');
    const normal=subset.filter(s=>s.normalMaterial),adopted=runs.flatMap(run=>run.corrections.filter(c=>c.adopted));
    // Collapse correlated corrections within each source instead of pretending each word is an independent trial.
    const correctedSources=runs.map(run=>run.corrections.filter(c=>c.adopted)).filter(c=>c.length);
    const correctionSuccesses=correctedSources.filter(c=>c.every(item=>item.correct===true)).length;
    const correctionFailures=correctedSources.filter(c=>c.some(item=>item.correct===false)).length;
    const normalQualified=normal.filter(s=>s[name].analysis==='qualified').length;
    let referenceCharacters=0,characterErrors=0,transcriptEvaluated=0,missingTranscript=0,clearCharacters=0,clearErrors=0,clearMissing=0;
    const clearSamples=subset.filter(s=>s.tags.includes('clear-mandarin-holdout'));
    clearMissing=clearSamples.filter(s=>s.expectedTranscript===null||s[name].transcript===null).length;
    for(const sample of subset)if(sample.expectedTranscript!==null){
      const actual=sample[name].transcript;
      if(actual===null){missingTranscript++;continue;}
      const distance=distances.get(JSON.stringify([sample.id,name]))!;
      referenceCharacters+=distance.characters;characterErrors+=distance.errors;transcriptEvaluated++;
      if(sample.tags.includes('clear-mandarin-holdout')){clearCharacters+=distance.characters;clearErrors+=distance.errors;}
    }
    const totals=new Map<string,bigint>();let unknownCharges=0;
    for(const charge of runs.flatMap(run=>run.charges)){
      if(charge.amount===null||charge.currency===null){unknownCharges++;continue;}
      totals.set(charge.currency,(totals.get(charge.currency)??0n)+micros(charge.amount));
    }
    const costsComplete=runs.every(run=>run.costComplete)&&unknownCharges===0,qualified=delivery.qualified;
    const time=runs.flatMap(run=>run.elapsedMs===null?[]:[run.elapsedMs]);
    return {attempted:runs.length,analysis,delivery,analysisQualifiedRate:rate(analysis.qualified,runs.length),normalMaterialCount:normal.length,
      normalAnalysisQualifiedRate:rate(normalQualified,normal.length),
      skipRate:rate(delivery.skipped,runs.length),qualifiedDeliveryRate:rate(qualified,runs.length),
      corrections:{adopted:adopted.length,correct:adopted.filter(c=>c.correct===true).length,incorrect:adopted.filter(c=>c.correct===false).length,unassessed:adopted.filter(c=>c.correct===null).length,
        precision:adopted.some(c=>c.correct===null)?null:rate(adopted.filter(c=>c.correct===true).length,adopted.length)},
      uncertainty:{unit:'unique-source' as const,
        normalAnalysis:proportionEvidence(normalQualified,normal.length-normalQualified),
        qualifiedDelivery:proportionEvidence(qualified,runs.length-qualified),
        sourcesWithEveryAdoptedCorrectionCorrect:{...proportionEvidence(correctionSuccesses,correctionFailures,correctedSources.length-correctionSuccesses-correctionFailures),
          withoutAdoptedCorrections:runs.length-correctedSources.length}},
      transcription:{annotated:subset.filter(s=>s.expectedTranscript!==null).length,evaluated:transcriptEvaluated,missingTranscript,referenceCharacters,characterErrors,characterErrorRate:rate(characterErrors,referenceCharacters)},
      clearMandarinHoldout:{samples:clearSamples.length,missing:clearMissing,referenceCharacters:clearCharacters,characterErrors:clearErrors,characterErrorRate:rate(clearErrors,clearCharacters)},
      facts:{qualifiedOutputs:qualified,unassessed:runs.filter(run=>run.delivery==='qualified'&&run.criticalFactViolations===null).length,
        knownCriticalViolations:runs.reduce((sum,run)=>sum+(run.criticalFactViolations??0),0)},
      latency:{known:time.length,missing:runs.length-time.length,p50Ms:quantile(time,.5),p95Ms:quantile(time,.95)},
      costs:{complete:costsComplete,unknownCharges,incompleteRuns:runs.filter(run=>!run.costComplete).length,
        currencies:[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,total])=>({currency,knownTotal:money(total),
          perQualifiedDelivery:costsComplete&&qualified?money((total+BigInt(qualified)-1n)/BigInt(qualified)):null}))}};
  };
  const pairEvidence=(subset:Sample[],choose:(sample:Sample)=>Preference=sample=>sample.blindPreference)=>{
    const counts=Object.fromEntries(preferences.map(result=>[result,subset.filter(s=>choose(s)===result).length])) as Record<Preference,number>;
    const assessed=subset.length-counts.unassessed;
    return {...counts,assessed,eligiblePairs:subset.filter(s=>s.baseline.delivery==='qualified'&&s.optimized.delivery==='qualified').length,
      optimizedPreferenceRate:rate(counts.optimized,assessed),optimizedWinsPerAttempt:rate(counts.optimized,subset.length),
      uncertainty:proportionEvidence(counts.optimized,assessed-counts.optimized,counts.unassessed)};
  };
  const entityEvidence=(subset:Sample[])=>({available:corpus.version===2,annotationCompleteness:'not-independently-verified' as const,
    offsetUnit:'raw-reference-unicode-codepoints' as const,
    kinds:entityKinds.map(kind=>{
      const bySource=subset.map(sample=>({sample,annotations:isV2(sample)?sample.entityAnnotations.filter(entity=>entity.kind===kind):[]}));
      const annotated=bySource.filter(source=>source.annotations.length),entities=annotated.flatMap(source=>source.annotations);
      const summarize=(name:'baseline'|'optimized')=>{
        const correct=entities.filter(entity=>entity[name]==='correct').length,incorrect=entities.filter(entity=>entity[name]==='incorrect').length;
        const sourceSuccess=annotated.filter(source=>source.annotations.every(entity=>entity[name]==='correct')).length;
        const sourceFailure=annotated.filter(source=>source.annotations.some(entity=>entity[name]==='incorrect')).length;
        return {correct,incorrect,unassessed:entities.length-correct-incorrect,assessed:correct+incorrect,
          assessedErrorRate:rate(incorrect,correct+incorrect),errorRate:correct+incorrect===entities.length?rate(incorrect,entities.length):null,
          missingTranscriptSources:annotated.filter(source=>source.sample[name].transcript===null).length,
          emptyTranscriptSources:annotated.filter(source=>source.sample[name].transcript!==null&&!source.sample[name].transcript!.trim()).length,
          sourcesWithEveryEntityCorrect:proportionEvidence(sourceSuccess,sourceFailure,annotated.length-sourceSuccess-sourceFailure)};
      };
      const assessedPairs=entities.filter(entity=>entity.baseline!=='unassessed'&&entity.optimized!=='unassessed');
      return {kind,annotationCount:entities.length,annotatedSources:annotated.length,taggedSources:subset.filter(sample=>sample.tags.includes(kind)).length,
        taggedSourcesMissingAnnotations:bySource.filter(source=>source.sample.tags.includes(kind)&&!source.annotations.length).length,
        baseline:summarize('baseline'),optimized:summarize('optimized'),paired:{assessed:assessedPairs.length,unassessed:entities.length-assessedPairs.length,
          improved:assessedPairs.filter(entity=>entity.baseline==='incorrect'&&entity.optimized==='correct').length,
          regressed:assessedPairs.filter(entity=>entity.baseline==='correct'&&entity.optimized==='incorrect').length,
          stableCorrect:assessedPairs.filter(entity=>entity.baseline==='correct'&&entity.optimized==='correct').length,
          stableIncorrect:assessedPairs.filter(entity=>entity.baseline==='incorrect'&&entity.optimized==='incorrect').length}};
    })});
  const dimensionEvidence=(subset:Sample[])=>({available:corpus.version===2,
    dimensions:blindDimensionNames.map(dimension=>({dimension,...pairEvidence(subset,sample=>isV2(sample)?sample.blindDimensions[dimension]:'unassessed')}))});
  const paired=pairEvidence(samples),baseline=aggregate('baseline'),optimized=aggregate('optimized'),pairCounts=paired;
  const entities=entityEvidence(samples),dimensions=dimensionEvidence(samples);
  const group=(subset:Sample[])=>({count:subset.length,baseline:aggregate('baseline',subset),optimized:aggregate('optimized',subset),blindPreference:pairEvidence(subset),entities:entityEvidence(subset),blindDimensions:dimensionEvidence(subset)});
  const assessed=samples.length-pairCounts.unassessed,preference=rate(pairCounts.optimized,assessed);
  const gates={authorizedReal:corpus.kind==='authorized-real',minimum50UniqueSources:samples.length>=50,
    normalAnalysisAtLeast90Percent:optimized.normalAnalysisQualifiedRate!==null&&optimized.normalAnalysisQualifiedRate>=.9,
    correctionPrecisionAtLeast99Percent:optimized.corrections.precision!==null&&optimized.corrections.precision>=.99,
    clearMandarinHoldoutCerAtMost5Percent:optimized.clearMandarinHoldout.missing===0&&optimized.clearMandarinHoldout.characterErrorRate!==null&&optimized.clearMandarinHoldout.characterErrorRate<=.05,
    zeroKnownCriticalFactViolations:optimized.facts.qualifiedOutputs>0&&optimized.facts.unassessed===0&&optimized.facts.knownCriticalViolations===0,
    blindPreferenceAtLeast70Percent:preference!==null&&preference>=.7,
    minimum50BlindAssessments:assessed>=50,
    everyDeliverablePairAssessed:!samples.some(s=>s.baseline.delivery==='qualified'&&s.optimized.delivery==='qualified'&&s.blindPreference==='unassessed'),
    completePipelineCosts:optimized.costs.complete&&baseline.costs.complete,
    completeLatency:optimized.latency.missing===0&&baseline.latency.missing===0,
    ...(corpus.version===2?{declaredRiskEntityAnnotationsComplete:entities.kinds.every(kind=>kind.taggedSourcesMissingAnnotations===0),
      declaredEntityAssessmentsComplete:entities.kinds.every(kind=>kind.baseline.unassessed===0&&kind.optimized.unassessed===0),
      everyDeliverableDimensionAssessed:dimensions.dimensions.every(dimension=>dimension.eligiblePairs>0&&dimension.assessed===dimension.eligiblePairs)}:{})};
  return {version:1,inputVersion:corpus.version,resultFingerprint:createHash('sha256').update(JSON.stringify(corpus)).digest('hex'),cohort:{id:corpus.cohortId,kind:corpus.kind,frozenAt:corpus.frozenAt,sourceCount:samples.length,baselineVersion:corpus.baselineVersion,optimizedVersion:corpus.optimizedVersion,
    fingerprint:createHash('sha256').update(JSON.stringify([corpus.cohortId,corpus.kind,corpus.frozenAt,corpus.baselineVersion,corpus.optimizedVersion,samples.map(s=>[s.id,s.sourceSha256,s.durationSeconds,s.normalMaterial,[...s.tags].sort(),s.expectedTranscript,
      ...(isV2(s)?['entity-annotation-v2',s.entityAnnotations.map(entity=>[entity.kind,entity.start,entity.end]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]:[])]).sort(([a],[b])=>String(a).localeCompare(String(b)))])).digest('hex')},
    durationBuckets:[[0,30],[30,60],[60,180],[180,600]].map(([from,to])=>({greaterThan:from,atMost:to,count:samples.filter(s=>s.durationSeconds>from&&s.durationSeconds<=to).length})),
    tags:[...new Set(samples.flatMap(s=>s.tags))].sort().map(tag=>({tag,count:samples.filter(s=>s.tags.includes(tag)).length})),
    stratified:{policyVersion:1,tagPolicy:'predefined-risk-tags-v1',
      riskTags:['brand','number','negation','accent','music','subtitle-conflict','multi-shot','clear-mandarin-holdout'].map(tag=>({tag,...group(samples.filter(s=>s.tags.includes(tag)))})),
      durationBuckets:[[0,30],[30,60],[60,180],[180,600]].map(([from,to])=>({greaterThan:from,atMost:to,...group(samples.filter(s=>s.durationSeconds>from&&s.durationSeconds<=to))})),
      limitations:['风险标签组可重叠，不能相加为独立样本；分组未设置验收阈值或统计显著性结论。','各风险组CER比较整条转写，不是品牌、数字或否定词的实体级错误率；标签必须在运行前冻结。','固定风险标签外仍保留全部标签计数，但没有自动为任意自由标签扩张分组；空组不产生100%通过。']},
    baseline,optimized,blindPreference:paired,entities,blindDimensions:dimensions,
    acceptance:{status:Object.values(gates).every(Boolean)?'provisional-targets-met':'not-established',gates,statisticalConclusion:'not-established' as const,productionApproval:false as const},
    uncertaintyLimitations:['95% Wilson区间仅描述已评估独立二项样本的近似抽样不确定性；素材去重不证明随机抽样、独立性、盲法或标注真实性。',
      '实体逐条错误率来自独立标注，不根据字符串相同或大模型自评推断正确；同片实体相关，区间仅按素材是否全部正确计算。实体配对变化和分项盲评不构成统计显著性检验，未设未经校准的分项通过阈值。',
      '纠错区间以素材为单位，衡量该素材已采纳纠错是否全部正确，不是按纠错条数计算的99%精确率区间；同一素材内多次修正不能扩大独立样本数。',
      '未评估标签不当成正确或错误，另报全队列最好/最坏界限；已失败、跳过、未知执行的任务不作为解析或交付成功。',
      'CER的字符及同素材纠错并非独立二项试验，不输出伪精确字符区间；这里也没有检验新旧配对差异的统计显著性。'],
    limitations:['离线文件声明的授权和标注不能由本工具独立验证；必须冻结真实授权素材与独立盲评。','初始阈值不是统计显著性结论，也不等于可直接发布；缺少纠错样本不能算精确率100%。','费用必须覆盖失败、跳过和未知执行；不能只导出成功任务。不同币种不相加，缺失费用不按零处理。','CER只比较已有标注且实际输出转写的样本，必须同时报告缺失转写和全队列合格率；静音空标注不产生字符分母。','此工具只筛查离线初始数值目标，不替代字段映射、权限费用、性能公平性、浏览器端到端与授权付费小样本验收。']};
}
