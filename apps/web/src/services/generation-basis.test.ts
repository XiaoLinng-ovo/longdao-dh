import { describe, it, expect } from 'vitest';
import { generationBasis } from './generation-basis';

describe('generation basis', () => {
  it('shows official fractional-second tails per clip without fabricating approval', () => {
    const duration={version:3,clipCount:3,targetSeconds:15,measuredSeconds:16.625,warningCodes:['MEDIA_DURATION_ADAPTED']};
    expect(generationBasis({audioSource:'model-native',mediaDuration:duration})?.mediaDuration).toEqual({targetSeconds:15,measuredSeconds:16.625,adjusted:true});
    for(const patch of [{clipCount:undefined},{clipCount:99},{measuredSeconds:18.1}])
      expect(generationBasis({audioSource:'model-native',mediaDuration:{...duration,...patch}})?.mediaDuration).toBeUndefined();
  });
  it('keeps target and measured durations separate without inventing billing or quality approval',()=>{
    const mediaDuration={version:2,targetSeconds:15,outputSeconds:15.625,measuredSeconds:15.648,adjustmentSeconds:.625,totalToleranceSeconds:1,timingMode:'preserve-native',warningCodes:['MEDIA_DURATION_ADAPTED']};
    const result=generationBasis({audioSource:'model-native',mediaDuration});
    expect(result?.mediaDuration).toEqual({targetSeconds:15,measuredSeconds:15.648,adjusted:true});
    expect(result?.scriptValidation).toBe('unknown');expect(result?.visualValidation).toBe('not-assessed');
    for(const patch of [{targetSeconds:181},{measuredSeconds:99},{measuredSeconds:NaN},{version:1}])
      expect(generationBasis({audioSource:'model-native',mediaDuration:{...mediaDuration,...patch}})?.mediaDuration).toBeUndefined();
  });
  it('accepts bound appearance supplements but not unresolved receipts or static camera proof',()=>{
    const checks=Object.fromEntries(['productIdentity','action','camera','geometry','captions','pace'].map(dimension=>[dimension,{status:'passed',reason:'Observed fixture',evidenceFrameIds:['shot-1-frame-0','shot-1-frame-1']}]));
    const original=structuredClone(checks);original.productIdentity.status='uncertain';
    checks.productIdentity.evidenceFrameIds=['shot-1-supplement-0'];
    const report={policyVersion:1,decision:'qualified',qualityResilienceVersion:2,qualityRequirements:{version:2},qualityRequirementsSha256:'c'.repeat(64),mediaSha256:'a'.repeat(64),binding:'b'.repeat(64),candidateId:'fixture',
      contentReviews:[{version:1,shots:[{shotIndex:1,checks:original}]}],effectiveContentReviews:[{version:1,shots:[{shotIndex:1,checks}]}],supplementalEvidence:[{shotIndex:1,requestId:'fixture-request',status:'observed'}]};
    const metadata={audioSource:'tts',visualValidation:'qualified',outputQualityPolicyVersion:1,outputQuality:report};
    expect(generationBasis(metadata)?.visualValidation).toBe('sampled-qualified');
    for(const status of ['unresolved','not-dispatched'])expect(generationBasis({...metadata,outputQuality:{...report,supplementalEvidence:[{...report.supplementalEvidence[0],status}]}})?.visualValidation).toBe('not-assessed');
    expect(generationBasis({...metadata,outputQuality:{...report,qualityResilienceVersion:undefined}})?.visualValidation).toBe('not-assessed');
    checks.camera.evidenceFrameIds=['shot-1-supplement-0','shot-1-supplement-1'];
    expect(generationBasis(metadata)?.visualValidation).toBe('not-assessed');
    expect(original.productIdentity.status).toBe('uncertain');
  });
  it('shows frozen optional pace warnings without claiming uncertain legacy or mandatory observations passed',()=>{
    const checks=Object.fromEntries(['productIdentity','action','camera','geometry','captions','pace'].map(dimension=>[dimension,{status:dimension==='pace'?'uncertain':'passed',reason:'节奏略慢',evidenceFrameIds:['shot-1-frame-0','shot-1-frame-1']}]));
    const report={policyVersion:1,decision:'qualified-with-warnings',qualityResilienceVersion:2,qualityRequirements:{version:2},qualityRequirementsSha256:'c'.repeat(64),mediaSha256:'a'.repeat(64),binding:'b'.repeat(64),candidateId:'fixture',
      issues:[{shotIndex:1,dimension:'pace',status:'uncertain',risk:'W',reason:'节奏略慢',secret:'not-public'}],contentReviews:[{version:1,shots:[{shotIndex:1,checks}]}]};
    const metadata={audioSource:'tts',visualValidation:'qualified-with-warnings',outputQualityPolicyVersion:1,outputQuality:report};
    expect(generationBasis(metadata)?.visualValidation).toBe('sampled-qualified-with-warnings');
    expect(generationBasis(metadata)?.qualityWarnings).toEqual([{shotIndex:1,dimension:'pace',reason:'节奏略慢'}]);
    expect(generationBasis({...metadata,outputQuality:{...report,qualityResilienceVersion:undefined}})?.visualValidation).toBe('not-assessed');
    checks.productIdentity.status='uncertain';
    expect(generationBasis(metadata)?.visualValidation).toBe('not-assessed');
  });
  it('shows sampled review only with a versioned matching report, never as continuous validation',()=>{
    const checks=Object.fromEntries(['productIdentity','action','camera','geometry','captions','pace'].map(key=>[key,{status:'passed',reason:'Local fixture only',evidenceFrameIds:['shot-1-frame-0','shot-1-frame-1']}]));
    const report={policyVersion:1,decision:'qualified',mediaSha256:'a'.repeat(64),binding:'b'.repeat(64),candidateId:'fixture',contentReviews:[{version:1,shots:[{shotIndex:1,checks}]}]};
    const metadata={audioSource:'model-native',visualValidation:'qualified',outputQualityPolicyVersion:1,outputQuality:report};
    expect(generationBasis(metadata)?.visualValidation).toBe('sampled-qualified');
    expect(generationBasis({...metadata,visualValidation:'qualified-with-warnings',outputQuality:{...report,decision:'qualified-with-warnings'}})?.visualValidation).toBe('sampled-qualified-with-warnings');
    for(const override of [{outputQuality:undefined},{outputQualityPolicyVersion:undefined},{visualValidation:'passed'},{outputQuality:{...report,contentReviews:[]}},{outputQuality:{...report,mediaSha256:'invalid'}},{outputQuality:{...report,policyVersion:2}}]){
      expect(generationBasis({...metadata,...override})?.visualValidation).toBe('not-assessed');
    }
    for(const contentReviews of [[null],[{version:1,shots:[]}],[{version:1,shots:[{shotIndex:1,checks:{}}]}],[{version:1,shots:[{shotIndex:1,checks:{...checks,action:{status:'uncertain',reason:'Not observed',evidenceFrameIds:['shot-1-frame-0','shot-1-frame-1']}}}]}],[{version:1,shots:[{shotIndex:1,checks},{shotIndex:1,checks}]}]]){
      expect(generationBasis({...metadata,outputQuality:{...report,contentReviews}})?.visualValidation).toBe('not-assessed');
    }
  });
  it('preserves advisory warnings instead of reporting a passed check',()=>{
    const result=generationBasis({audioSource:'model-native',nativeScriptValidation:'warning',nativeCheckWarnings:[{code:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',shotIndex:1,stage:'transcription',secret:'must-not-leak'}]});
    expect(result?.scriptValidation).toBe('warning');
    expect(result?.checkWarnings).toEqual([{code:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',shotIndex:1,stage:'transcription'}]);
  });
  it('preserves human review as distinct from automatic validation', () => {
    expect(generationBasis({audioSource:'model-native',nativeScriptValidation:'human-approved'})?.scriptValidation).toBe('human-approved');
  });
  it('maps only known audio modes and never infers successful checks', () => {
    expect(generationBasis({})).toBeUndefined();
    expect(generationBasis({ audioSource: 'model-native', storyboardProvenance: { revision: 3, confirmedAt: '2026-11-21T01:00:00Z' }, nativeScriptValidation: 'passed' })).toEqual({ audioSource: 'model-native', storyboardRevision: 3, confirmedAt: '2026-11-21T01:00:00Z', scriptValidation: 'passed', visualValidation: 'not-assessed' });
    expect(generationBasis({ audioSource: 'tts', storyboardProvenance: { revision: -1, confirmedAt: 'bad' }, nativeScriptValidation: 'invented', visualValidation: 'passed' })).toEqual({ audioSource: 'tts', storyboardRevision: undefined, confirmedAt: undefined, scriptValidation: 'unknown', visualValidation: 'not-assessed' });
  });
});

