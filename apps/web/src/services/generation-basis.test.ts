import { describe, it, expect } from 'vitest';
import { generationBasis } from './generation-basis';

describe('generation basis', () => {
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

