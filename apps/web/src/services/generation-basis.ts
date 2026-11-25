import type { VideoMaterial } from '../features/workspace/types';

export function generationBasis(metadata: Record<string, unknown>): VideoMaterial['generationBasis'] {
  if (metadata.audioSource !== 'model-native' && metadata.audioSource !== 'tts') return undefined;
  const source = metadata.storyboardProvenance;
  const provenance = source && typeof source === 'object' && !Array.isArray(source) ? source as Record<string, unknown> : {};
  return { audioSource: metadata.audioSource,
    storyboardRevision: typeof provenance.revision === 'number' && Number.isSafeInteger(provenance.revision) && provenance.revision > 0 ? provenance.revision : undefined,
    confirmedAt: typeof provenance.confirmedAt === 'string' && Number.isFinite(Date.parse(provenance.confirmedAt)) ? provenance.confirmedAt : undefined,
    scriptValidation: metadata.nativeScriptValidation === 'passed' || metadata.nativeScriptValidation === 'human-approved' || metadata.nativeScriptValidation === 'not-requested' || metadata.nativeScriptValidation === 'warning' ? metadata.nativeScriptValidation : 'unknown',
    ...(Array.isArray(metadata.nativeCheckWarnings)&&metadata.nativeCheckWarnings.length?{checkWarnings:metadata.nativeCheckWarnings.filter((item):item is {code:string;shotIndex:number;stage:string}=>
      Boolean(item)&&typeof item==='object'&&typeof item.code==='string'&&Number.isSafeInteger(item.shotIndex)&&item.shotIndex>0&&['transcription','text-inspection'].includes(item.stage))
      .map(({code,shotIndex,stage})=>({code,shotIndex,stage}))}:{}),
    visualValidation: 'not-assessed' };
}

