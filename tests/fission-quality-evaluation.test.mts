import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateFissionQuality,validateEvaluationCorpus,blindDimensionNames,type EvaluationCorpus } from '../scripts/lib/fission-quality-evaluation.mts';
const run=()=>({analysis:'qualified' as const,delivery:'qualified' as const,transcript:'真实口播',elapsedMs:1000,corrections:[{adopted:true,correct:true}],charges:[{amount:'0.100001',currency:'CNY'}],costComplete:true,criticalFactViolations:0});
const corpus=(count=2):EvaluationCorpus=>({version:1,cohortId:'frozen-fixture',authorizationRef:'fixture-private-authorization',kind:'synthetic',frozenAt:'2026-11-27T00:00:00Z',baselineVersion:'fixture-old-v2',optimizedVersion:'fixture-new-v3',samples:Array.from({length:count},(_,i)=>({
  id:'sample-'+i,sourceSha256:createHash('sha256').update('sample-'+i).digest('hex'),durationSeconds:i?600:30,normalMaterial:true,tags:['fixture','clear-mandarin-holdout'],expectedTranscript:'真实口播',baseline:{...run(),transcript:'真实扣播'},optimized:run(),blindPreference:'optimized'}))});
const corpusV2=(count=2):Extract<EvaluationCorpus,{version:2}>=>{
  const input=corpus(count);
  return {...input,version:2,samples:input.samples.map(sample=>({...sample,entityAnnotations:[],
    blindDimensions:Object.fromEntries(blindDimensionNames.map(dimension=>[dimension,'optimized'])) as Record<typeof blindDimensionNames[number],'optimized'>}))};
};

test('v1 stays strict and does not invent entity annotations or dimension assessments from an overall preference',()=>{
  const input=corpus(50);input.kind='authorized-real';const result=evaluateFissionQuality(input);
  assert.equal(result.acceptance.status,'provisional-targets-met');assert.equal(result.inputVersion,1);
  assert.equal(result.entities.available,false);assert.equal(result.blindDimensions.available,false);
  assert.ok(result.entities.kinds.every(kind=>kind.annotationCount===0&&kind.optimized.errorRate===null));
  assert.ok(result.blindDimensions.dimensions.every(dimension=>dimension.assessed===0&&dimension.unassessed===50));
  assert.equal(result.blindPreference.optimizedPreferenceRate,1);
  assert.equal(Object.hasOwn(result.acceptance.gates,'declaredRiskEntityAnnotationsComplete'),false);
  assert.throws(()=>validateEvaluationCorpus({...input,version:2}),/INPUT_INVALID/);
  const v2=corpusV2();assert.throws(()=>validateEvaluationCorpus({...v2,version:1}),/INPUT_INVALID/);
});
test('entity assessments distinguish improved numbers from a regressed negation using raw Unicode reference spans',()=>{
  const input=corpusV2(1),sample=input.samples[0];sample.expectedTranscript='𠮷牌容量500ml，不掉粉';
  sample.baseline.transcript='𠮷牌容量600ml，不掉粉';sample.optimized.transcript='𠮷牌容量500ml，掉粉';sample.tags=['brand','number','negation'];
  sample.entityAnnotations=[{kind:'brand',start:0,end:2,baseline:'correct',optimized:'correct'},
    {kind:'number',start:4,end:9,baseline:'incorrect',optimized:'correct'},
    {kind:'specification',start:4,end:9,baseline:'incorrect',optimized:'correct'},
    {kind:'negation',start:10,end:11,baseline:'correct',optimized:'incorrect'}];
  const result=evaluateFissionQuality(input),number=result.entities.kinds.find(kind=>kind.kind==='number')!,negation=result.entities.kinds.find(kind=>kind.kind==='negation')!;
  assert.equal(result.inputVersion,2);assert.equal(result.entities.available,true);assert.equal(number.baseline.errorRate,1);assert.equal(number.optimized.errorRate,0);
  assert.equal(number.paired.improved,1);assert.equal(number.paired.regressed,0);assert.equal(negation.optimized.errorRate,1);assert.equal(negation.paired.regressed,1);
  assert.equal(result.entities.kinds.find(kind=>kind.kind==='brand')!.paired.stableCorrect,1);
  assert.equal(result.stratified.riskTags.find(group=>group.tag==='number')!.entities.kinds.find(kind=>kind.kind==='number')!.annotationCount,1);
  const serialized=JSON.stringify(result);assert.ok(!serialized.includes(sample.expectedTranscript));assert.ok(!serialized.includes(sample.baseline.transcript));
  assert.ok(!serialized.includes(sample.sourceSha256));assert.ok(!serialized.includes('fixture-private-authorization'));
});
test('same-source entities do not inflate independent source confidence intervals',()=>{
  const input=corpusV2(1),sample=input.samples[0];sample.expectedTranscript='甲乙'.repeat(100);sample.optimized.transcript=sample.expectedTranscript;
  sample.entityAnnotations=Array.from({length:100},(_,i)=>({kind:'brand',start:i*2,end:i*2+2,baseline:'incorrect',optimized:'correct'}));
  const brand=evaluateFissionQuality(input).entities.kinds[0];assert.equal(brand.annotationCount,100);assert.equal(brand.annotatedSources,1);
  assert.equal(brand.optimized.sourcesWithEveryEntityCorrect.assessed,1);assert.equal(brand.paired.improved,100);
  assert.ok(Math.abs(brand.optimized.sourcesWithEveryEntityCorrect.interval.bounds!.lower-.20654931437723745)<1e-12);
});
test('missing transcripts, unknown entity labels and absent blind pairs cannot become successful evidence',()=>{
  const input=corpusV2(1),sample=input.samples[0];sample.entityAnnotations=[{kind:'number',start:0,end:2,baseline:'correct',optimized:'unassessed'}];
  sample.optimized.transcript=null;sample.optimized.analysis='unknown';sample.optimized.delivery='unknown';sample.blindPreference='unassessed';
  for(const dimension of blindDimensionNames)sample.blindDimensions[dimension]='unassessed';
  const result=evaluateFissionQuality(input),number=result.entities.kinds.find(kind=>kind.kind==='number')!;
  assert.equal(number.optimized.missingTranscriptSources,1);assert.equal(number.optimized.errorRate,null);assert.equal(number.optimized.assessedErrorRate,null);
  assert.equal(number.paired.unassessed,1);assert.equal(number.optimized.sourcesWithEveryEntityCorrect.unassessed,1);
  assert.deepEqual(number.optimized.sourcesWithEveryEntityCorrect.fullCohortBounds,{lower:0,upper:1});
  assert.equal(result.acceptance.gates.declaredEntityAssessmentsComplete,false);assert.equal(result.acceptance.gates.everyDeliverableDimensionAssessed,false);
  assert.ok(result.blindDimensions.dimensions.every(dimension=>dimension.assessed===0&&dimension.eligiblePairs===0));
});
test('dimension preferences reveal camera regression without overwriting the overall blind choice',()=>{
  const input=corpusV2(2);input.samples[0].blindDimensions.cameraExecution='baseline';input.samples[1].blindDimensions.cameraExecution='tie';
  const result=evaluateFissionQuality(input),camera=result.blindDimensions.dimensions.find(dimension=>dimension.dimension==='cameraExecution')!;
  assert.equal(result.blindPreference.optimizedPreferenceRate,1);assert.equal(camera.optimizedPreferenceRate,0);assert.equal(camera.assessed,2);assert.equal(camera.baseline,1);assert.equal(camera.tie,1);
  assert.equal(result.blindDimensions.dimensions.find(dimension=>dimension.dimension==='spokenNaturalness')!.optimizedPreferenceRate,1);
  assert.equal(result.stratified.durationBuckets[0].blindDimensions.dimensions.find(dimension=>dimension.dimension==='cameraExecution')!.baseline,1);
  assert.equal(result.stratified.durationBuckets[3].blindDimensions.dimensions.find(dimension=>dimension.dimension==='cameraExecution')!.tie,1);
  assert.equal(result.acceptance.statisticalConclusion,'not-established');assert.equal(result.acceptance.productionApproval,false);
});
test('v2 cannot satisfy completeness gates by omitting tagged entities, declared labels or a dimension',()=>{
  const input=corpusV2(50);input.kind='authorized-real';input.samples[0].tags.push('negation');
  let result=evaluateFissionQuality(input);assert.equal(result.acceptance.gates.declaredRiskEntityAnnotationsComplete,false);assert.equal(result.acceptance.status,'not-established');
  input.samples[0].entityAnnotations=[{kind:'negation',start:0,end:1,baseline:'correct',optimized:'unassessed'}];
  result=evaluateFissionQuality(input);assert.equal(result.acceptance.gates.declaredRiskEntityAnnotationsComplete,true);assert.equal(result.acceptance.gates.declaredEntityAssessmentsComplete,false);
  input.samples[0].entityAnnotations[0].optimized='correct';input.samples[0].blindDimensions.cameraExecution='unassessed';
  result=evaluateFissionQuality(input);assert.equal(result.acceptance.gates.everyDeliverableDimensionAssessed,false);
  input.samples[0].blindDimensions.cameraExecution='tie';result=evaluateFissionQuality(input);assert.equal(result.acceptance.status,'provisional-targets-met');
});
test('strict v2 rejects fabricated schemas, invalid codepoint spans, duplicate or overlapping entities and impossible blind pairs',()=>{
  const mutations=[
    (s:any)=>s.entityAnnotations[0].kind='price-auto-approved',
    (s:any)=>s.entityAnnotations[0].confidence=.99,
    (s:any)=>s.entityAnnotations[0].start=-1,
    (s:any)=>s.entityAnnotations[0].start=.5,
    (s:any)=>s.entityAnnotations[0].end=0,
    (s:any)=>s.entityAnnotations[0].end=5,
    (s:any)=>s.entityAnnotations.push({...s.entityAnnotations[0]}),
    (s:any)=>s.entityAnnotations.push({...s.entityAnnotations[0],start:1,end:3}),
    (s:any)=>s.expectedTranscript=null,
    (s:any)=>{s.expectedTranscript='  甲乙';s.entityAnnotations[0].end=2;},
    (s:any)=>s.baseline.transcript=null,
    (s:any)=>s.optimized.transcript='',
    (s:any)=>s.entityAnnotations[0].optimized=true,
    (s:any)=>delete s.blindDimensions.cameraExecution,
    (s:any)=>s.blindDimensions.cameraExecution='5/5',
    (s:any)=>s.blindDimensions.extra='optimized',
    (s:any)=>{s.optimized.delivery='failed';s.blindPreference='unassessed';},
  ];
  for(const mutate of mutations){const input=corpusV2(1),sample=input.samples[0];sample.entityAnnotations=[{kind:'brand',start:0,end:2,baseline:'correct',optimized:'correct'}];mutate(sample);assert.throws(()=>validateEvaluationCorpus(input),/INPUT_INVALID/);}
  const unicode=corpusV2(1);unicode.samples[0].expectedTranscript='𠮷牌';unicode.samples[0].entityAnnotations=[{kind:'brand',start:0,end:3,baseline:'correct',optimized:'correct'}];
  assert.throws(()=>validateEvaluationCorpus(unicode),/INPUT_INVALID/);unicode.samples[0].entityAnnotations[0].end=2;assert.doesNotThrow(()=>validateEvaluationCorpus(unicode));
});
test('v2 has bounded entity counts and freezes entity scopes separately from observed outcomes',()=>{
  const input=corpusV2(1),sample=input.samples[0];sample.entityAnnotations=[{kind:'brand',start:0,end:1,baseline:'correct',optimized:'correct'},{kind:'number',start:1,end:2,baseline:'incorrect',optimized:'correct'}];
  const first=evaluateFissionQuality(input);sample.entityAnnotations.reverse();assert.equal(evaluateFissionQuality(input).cohort.fingerprint,first.cohort.fingerprint);
  const before=evaluateFissionQuality(input);sample.entityAnnotations[0].optimized='incorrect';const after=evaluateFissionQuality(input);
  assert.equal(before.cohort.fingerprint,after.cohort.fingerprint);assert.notEqual(before.resultFingerprint,after.resultFingerprint);
  sample.entityAnnotations[0].end=3;assert.notEqual(evaluateFissionQuality(input).cohort.fingerprint,after.cohort.fingerprint);
  const excessive=corpusV2(67);for(const source of excessive.samples){source.expectedTranscript='甲'.repeat(300);source.entityAnnotations=Array.from({length:300},(_,i)=>({kind:'brand',start:i,end:i+1,baseline:'correct',optimized:'correct'}));}
  assert.throws(()=>validateEvaluationCorpus(excessive),/INPUT_INVALID/);
  excessive.samples.splice(66);excessive.samples[0].entityAnnotations.push({kind:'brand',start:0,end:1,baseline:'correct',optimized:'correct'});
  assert.throws(()=>validateEvaluationCorpus(excessive),/INPUT_INVALID/);
});
test('v2 CLI preserves detailed evidence without leaking annotations and rejects invalid input before writing a report',()=>{
  const directory=mkdtempSync(join(tmpdir(),'fission-evaluation-v2-'));try{
    const input=join(directory,'corpus.json'),output=join(directory,'report.json'),badOutput=join(directory,'invalid-report.json'),value=corpusV2(1);
    value.samples[0].entityAnnotations=[{kind:'brand',start:0,end:2,baseline:'incorrect',optimized:'correct'}];
    writeFileSync(input,JSON.stringify(value));
    const args=['--import','tsx','scripts/evaluate-fission-quality.mts','--input',input,'--output',output];
    const env={...process.env,DATABASE_URL:'postgresql://invalid',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    execFileSync(process.execPath,args,{windowsHide:true,timeout:20000,env});
    const serialized=readFileSync(output,'utf8'),report=JSON.parse(serialized);
    assert.equal(report.inputVersion,2);assert.equal(report.entities.kinds[0].paired.improved,1);assert.equal(report.blindDimensions.dimensions.length,7);
    assert.ok(!serialized.includes('真实口播'));assert.ok(!serialized.includes('fixture-private-authorization'));assert.ok(!serialized.includes(value.samples[0].sourceSha256));
    value.samples[0].entityAnnotations[0].end=40001;writeFileSync(input,JSON.stringify(value));
    const rejected=spawnSync(process.execPath,[...args.slice(0,-1),badOutput],{windowsHide:true,timeout:20000,env});assert.notEqual(rejected.status,0);
    assert.throws(()=>readFileSync(badOutput),/ENOENT/);assert.equal(readFileSync(output,'utf8'),serialized);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('paired evaluation reports CER, exact separated costs and provisional acceptance without publishing data',()=>{
  const input=corpus(50);input.kind='authorized-real';const result=evaluateFissionQuality(input);
  assert.equal(result.baseline.transcription.characterErrorRate,.25);assert.equal(result.optimized.transcription.characterErrorRate,0);
  assert.equal(result.optimized.corrections.precision,1);assert.equal(result.optimized.costs.currencies[0].knownTotal,'5.000050');
  assert.equal(result.optimized.costs.currencies[0].perQualifiedDelivery,'0.100001');assert.equal(result.acceptance.status,'provisional-targets-met');
  const serialized=JSON.stringify(result);assert.ok(!serialized.includes('真实口播'));assert.ok(!serialized.includes('真实扣播'));assert.ok(!serialized.includes('fixture-private-authorization'));assert.ok(!serialized.includes(input.samples[0].sourceSha256));
  assert.equal(result.cohort.fingerprint,evaluateFissionQuality({...input,samples:[...input.samples].reverse()}).cohort.fingerprint);
  input.samples[0].expectedTranscript='不同标注';assert.notEqual(result.cohort.fingerprint,evaluateFissionQuality(input).cohort.fingerprint);
});
test('failures, skipped and unknown attempts stay in the denominator and costs',()=>{
  const input=corpus(4);const statuses=['qualified','skipped','failed','unknown'] as const;
  input.samples.forEach((s,i)=>{s.optimized.analysis=statuses[i];s.optimized.delivery=statuses[i];if(i)s.blindPreference='unassessed';});
  const result=evaluateFissionQuality(input);assert.equal(result.optimized.qualifiedDeliveryRate,.25);assert.equal(result.optimized.skipRate,.25);
  assert.equal(result.optimized.costs.currencies[0].knownTotal,'0.400004');assert.equal(result.optimized.costs.currencies[0].perQualifiedDelivery,'0.400004');
  assert.equal(result.blindPreference.optimizedWinsPerAttempt,.25);assert.equal(result.acceptance.status,'not-established');
});
test('frozen risk groups reveal a minority regression without leaking source annotations',()=>{
  const input=corpus(10);input.samples.forEach(s=>s.tags=['clear-mandarin-holdout']);
  input.samples[0].tags.push('number','negation');input.samples[0].optimized.transcript='错误转写';input.samples[0].blindPreference='baseline';
  const result=evaluateFissionQuality(input),number=result.stratified.riskTags.find(g=>g.tag==='number')!;
  assert.equal(result.optimized.transcription.characterErrorRate,.1);assert.equal(number.optimized.transcription.characterErrorRate,1);
  assert.equal(number.count,1);assert.equal(number.optimized.attempted,1);assert.equal(number.baseline.transcription.characterErrors,1);
  assert.equal(number.blindPreference.optimizedPreferenceRate,0);assert.equal(result.blindPreference.optimizedPreferenceRate,.9);
  assert.equal(result.stratified.riskTags.find(g=>g.tag==='negation')!.count,1,'overlapping tags retain one source per group');
  assert.equal(result.cohort.sourceCount,10,'overlap never increases the whole cohort');
  const serialized=JSON.stringify(result.stratified);assert.ok(!serialized.includes('错误转写'));assert.ok(!serialized.includes(input.samples[0].id));assert.ok(!serialized.includes(input.samples[0].sourceSha256));
});
test('duration strata retain failed long sources, missing transcripts, unknown costs and unassessed comparisons',()=>{
  const input=corpus(8),durations=[30,30.01,60,60.01,180,180.01,300,600];
  input.samples.forEach((s,i)=>s.durationSeconds=durations[i]);
  const long=input.samples[7];long.optimized.analysis='unknown';long.optimized.delivery='unknown';long.optimized.transcript=null;
  long.optimized.costComplete=false;long.optimized.charges=[{amount:null,currency:'CNY'}];long.optimized.elapsedMs=null;long.blindPreference='unassessed';
  const result=evaluateFissionQuality(input),groups=result.stratified.durationBuckets;
  assert.deepEqual(groups.map(g=>g.count),[1,2,2,3]);assert.deepEqual(groups.map(g=>g.count),result.durationBuckets.map(g=>g.count));
  const group=groups[3];assert.equal(group.optimized.qualifiedDeliveryRate,2/3);assert.equal(group.optimized.delivery.unknown,1);
  assert.equal(group.optimized.transcription.missingTranscript,1);assert.equal(group.optimized.costs.complete,false);
  assert.ok(group.optimized.costs.currencies.every(c=>c.perQualifiedDelivery===null));assert.equal(group.optimized.latency.missing,1);
  assert.equal(group.blindPreference.unassessed,1);assert.equal(group.blindPreference.optimizedWinsPerAttempt,2/3);
  assert.equal(group.blindPreference.uncertainty.fullCohortBounds!.lower,2/3);
});
test('empty risk and duration groups return null rates rather than invented perfect evidence',()=>{
  const result=evaluateFissionQuality(corpus(1)),brand=result.stratified.riskTags.find(g=>g.tag==='brand')!;
  assert.equal(brand.count,0);assert.equal(brand.optimized.analysisQualifiedRate,null);assert.equal(brand.optimized.corrections.precision,null);
  assert.equal(brand.optimized.transcription.characterErrorRate,null);assert.equal(brand.optimized.uncertainty.normalAnalysis.interval.bounds,null);
  assert.equal(brand.blindPreference.optimizedPreferenceRate,null);assert.equal(result.stratified.durationBuckets[3].count,0);
});
test('arbitrary tags keep counts but do not create unbounded detailed report groups or new gates',()=>{
  const input=corpus(50);input.kind='authorized-real';input.samples.forEach(s=>s.tags.push('freeform-customer-tag'));
  const result=evaluateFissionQuality(input);assert.equal(result.stratified.riskTags.length,8);
  assert.equal(result.tags.find(t=>t.tag==='freeform-customer-tag')!.count,50);
  assert.equal(result.acceptance.status,'provisional-targets-met');assert.equal(result.acceptance.productionApproval,false);
});
test('no correction evidence or unassessed adopted corrections are not 100 percent precision',()=>{
  const input=corpus();input.samples.forEach(s=>s.optimized.corrections=[]);assert.equal(evaluateFissionQuality(input).optimized.corrections.precision,null);
  input.samples[0].optimized.corrections=[{adopted:true,correct:null}];assert.equal(evaluateFissionQuality(input).optimized.corrections.unassessed,1);
  assert.equal(evaluateFissionQuality(input).acceptance.gates.correctionPrecisionAtLeast99Percent,false);
});
test('perfect small samples retain wide source-level uncertainty without becoming production approval',()=>{
  const input=corpus(1),result=evaluateFissionQuality(input);
  const evidence=result.optimized.uncertainty.normalAnalysis;
  assert.equal(evidence.assessedRate,1);assert.equal(evidence.assessed,1);
  assert.equal(evidence.interval.method,'wilson-score');assert.equal(evidence.interval.confidenceLevel,.95);
  assert.ok(evidence.interval.bounds);assert.ok(Math.abs(evidence.interval.bounds.lower-.20654931437723745)<1e-12);
  assert.equal(evidence.interval.bounds.upper,1);
  assert.equal(result.acceptance.productionApproval,false);assert.equal(result.acceptance.statisticalConclusion,'not-established');
  const larger=evaluateFissionQuality(corpus(50)).optimized.uncertainty.normalAnalysis.interval.bounds;
  assert.ok(larger);assert.ok(larger.lower>evidence.interval.bounds.lower);assert.ok(larger.lower<.99);
});
test('multiple corrections in one source never inflate independent correction source counts',()=>{
  const input=corpus(1);input.samples[0].optimized.corrections=Array.from({length:1000},()=>({adopted:true,correct:true}));
  const result=evaluateFissionQuality(input),evidence=result.optimized.uncertainty.sourcesWithEveryAdoptedCorrectionCorrect;
  assert.equal(result.optimized.corrections.adopted,1000);assert.equal(evidence.assessed,1);assert.equal(evidence.total,1);
  assert.equal(evidence.withoutAdoptedCorrections,0);assert.ok(evidence.interval.bounds!.lower<.21);
  input.samples[0].optimized.corrections[1].correct=false;
  const failed=evaluateFissionQuality(input).optimized.uncertainty.sourcesWithEveryAdoptedCorrectionCorrect;
  assert.equal(failed.successes,0);assert.equal(failed.failures,1);assert.equal(failed.interval.bounds!.lower,0);
  assert.ok(Math.abs(failed.interval.bounds!.upper-.7934506856227626)<1e-12);
});
test('unassessed corrections have explicit cohort bounds and do not enter assessed interval denominators',()=>{
  const input=corpus(4);
  input.samples[1].optimized.corrections=[{adopted:true,correct:null}];
  input.samples[2].optimized.corrections=[{adopted:true,correct:false},{adopted:true,correct:null}];
  input.samples[3].optimized.corrections=[{adopted:false,correct:true}];
  const result=evaluateFissionQuality(input),evidence=result.optimized.uncertainty.sourcesWithEveryAdoptedCorrectionCorrect;
  assert.equal(evidence.successes,1);assert.equal(evidence.failures,1);assert.equal(evidence.unassessed,1);assert.equal(evidence.assessed,2);
  assert.equal(evidence.withoutAdoptedCorrections,1);assert.deepEqual(evidence.fullCohortBounds,{lower:1/3,upper:2/3});
  assert.equal(result.optimized.corrections.precision,null);
});
test('unknown blind labels stay visible in full-cohort bounds while ties count as non-wins',()=>{
  const input=corpus(4);input.samples[1].blindPreference='tie';input.samples[2].blindPreference='baseline';input.samples[3].blindPreference='unassessed';
  const evidence=evaluateFissionQuality(input).blindPreference.uncertainty;
  assert.equal(evidence.successes,1);assert.equal(evidence.failures,2);assert.equal(evidence.unassessed,1);assert.equal(evidence.assessedRate,1/3);
  assert.deepEqual(evidence.fullCohortBounds,{lower:.25,upper:.5});assert.ok(evidence.interval.bounds);
  input.samples.forEach(sample=>{sample.blindPreference='unassessed';});
  const missing=evaluateFissionQuality(input).blindPreference.uncertainty;
  assert.equal(missing.assessedRate,null);assert.equal(missing.interval.bounds,null);assert.deepEqual(missing.fullCohortBounds,{lower:0,upper:1});
});
test('absent correction and normal-material populations have no fabricated rates or intervals',()=>{
  const input=corpus();input.samples.forEach(sample=>{sample.normalMaterial=false;sample.optimized.corrections=[];});
  const result=evaluateFissionQuality(input);
  for(const evidence of [result.optimized.uncertainty.normalAnalysis,result.optimized.uncertainty.sourcesWithEveryAdoptedCorrectionCorrect]){
    assert.equal(evidence.total,0);assert.equal(evidence.assessedRate,null);assert.equal(evidence.interval.bounds,null);assert.equal(evidence.fullCohortBounds,null);
  }
  assert.equal(result.optimized.uncertainty.sourcesWithEveryAdoptedCorrectionCorrect.withoutAdoptedCorrections,2);
});
test('unknown costs never become zero and currencies are not summed or silently converted',()=>{
  const input=corpus();input.samples[0].optimized.charges.push({amount:'0.200002',currency:'USD'});
  let result=evaluateFissionQuality(input);assert.deepEqual(result.optimized.costs.currencies.map(c=>[c.currency,c.knownTotal]),[['CNY','0.200002'],['USD','0.200002']]);
  input.samples[1].optimized.costComplete=false;input.samples[1].optimized.charges.push({amount:null,currency:'CNY'});
  result=evaluateFissionQuality(input);assert.equal(result.optimized.costs.complete,false);assert.equal(result.optimized.costs.unknownCharges,1);assert.ok(result.optimized.costs.currencies.every(c=>c.perQualifiedDelivery===null));
});
test('missing output transcripts and silent annotations keep explicit counts, errors use unicode characters',()=>{
  const input=corpus();input.samples[0].optimized.transcript=null;input.samples[1].expectedTranscript='';input.samples[1].optimized.transcript='';
  let result=evaluateFissionQuality(input);assert.equal(result.optimized.transcription.missingTranscript,1);assert.equal(result.optimized.transcription.characterErrorRate,null);
  input.samples[1].expectedTranscript='𠮷好';input.samples[1].optimized.transcript='𠮷坏';result=evaluateFissionQuality(input);assert.equal(result.optimized.transcription.referenceCharacters,2);assert.equal(result.optimized.transcription.characterErrors,1);
});
test('ties count as assessed but not optimized wins; incomplete latency and synthetic corpus never pass',()=>{
  const input=corpus(50);input.samples[0].blindPreference='tie';input.samples[0].optimized.elapsedMs=null;
  const result=evaluateFissionQuality(input);assert.equal(result.blindPreference.assessed,50);assert.equal(result.blindPreference.optimizedPreferenceRate,.98);
  assert.equal(result.acceptance.gates.authorizedReal,false);assert.equal(result.acceptance.gates.completeLatency,false);assert.equal(result.optimized.latency.missing,1);
});
test('strict input rejects duplicate sources, incomplete pairs, invented fields, invalid money and impossible delivery',()=>{
  const mutations=[
    (c:any)=>c.samples[1].sourceSha256=c.samples[0].sourceSha256,
    (c:any)=>c.samples[1].id=c.samples[0].id,
    (c:any)=>delete c.samples[0].baseline,
    (c:any)=>c.samples[0].optimized.apiKey='secret',
    (c:any)=>c.samples[0].optimized.charges[0].amount=-1,
    (c:any)=>c.samples[0].optimized.charges[0].amount='0.1234567',
    (c:any)=>c.samples[0].optimized.charges[0].currency=null,
    (c:any)=>c.samples[0].optimized.charges[0].amount=null,
    (c:any)=>c.samples[0].optimized.analysis='failed',
    (c:any)=>c.samples[0].durationSeconds=601,
    (c:any)=>{c.samples[0].optimized.delivery='failed';},
  ];
  for(const mutate of mutations){const input=corpus();mutate(input);assert.throws(()=>validateEvaluationCorpus(input),/FISSION_EVALUATION_INPUT_INVALID/);}
});
test('distance work cap rejects expensive corpus rather than truncating raw speech',()=>{
  const input=corpus(1);input.samples[0].expectedTranscript='甲'.repeat(5000);input.samples[0].optimized.transcript='乙'.repeat(5000);
  assert.throws(()=>evaluateFissionQuality(input),/DISTANCE_BUDGET_EXCEEDED/);
  input.samples[0].expectedTranscript='甲'.repeat(20000);input.samples[0].optimized.transcript='甲'.repeat(20000);input.samples[0].baseline.transcript='甲'.repeat(19999)+'乙';
  const result=evaluateFissionQuality(input);assert.equal(result.optimized.transcription.referenceCharacters,20000);assert.equal(result.baseline.transcription.characterErrors,1);
});
test('missing or wrong critical facts and missing clear-speech annotations cannot satisfy provisional gates',()=>{
  const input=corpus(50);input.kind='authorized-real';input.samples[0].optimized.criticalFactViolations=null;
  assert.equal(evaluateFissionQuality(input).acceptance.gates.zeroKnownCriticalFactViolations,false);
  input.samples[0].optimized.criticalFactViolations=1;assert.equal(evaluateFissionQuality(input).optimized.facts.knownCriticalViolations,1);
  input.samples[0].expectedTranscript=null;assert.equal(evaluateFissionQuality(input).acceptance.gates.clearMandarinHoldoutCerAtMost5Percent,false);
  input.samples.forEach(s=>s.tags=[]);assert.equal(evaluateFissionQuality(input).acceptance.gates.clearMandarinHoldoutCerAtMost5Percent,false);
});
test('local CLI has no provider/database dependencies, writes new reports and refuses to overwrite',()=>{
  const directory=mkdtempSync(join(tmpdir(),'fission-evaluation-'));try{
    const input=join(directory,'corpus.json'),output=join(directory,'report.json');writeFileSync(input,JSON.stringify(corpus()));
    const args=['--import','tsx','scripts/evaluate-fission-quality.mts','--input',input,'--output',output];
    execFileSync(process.execPath,args,{windowsHide:true,timeout:20000,env:{...process.env,DATABASE_URL:'postgresql://invalid',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    const first=readFileSync(output,'utf8');assert.equal(JSON.parse(first).cohort.sourceCount,2);
    const repeat=spawnSync(process.execPath,args,{windowsHide:true,timeout:20000});assert.notEqual(repeat.status,0);assert.equal(readFileSync(output,'utf8'),first);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
