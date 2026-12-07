import { digest } from './reference-expression-blueprint.js';
import { HttpError } from './http.js';
import type { OriginalPlan } from './original-plan.js';
import { createHash } from 'node:crypto';
import { OriginalNativeMediaError } from './original-native-media.js';
import type { Transcript } from './ai-providers/speech.js';
import { synchronizeStoryboardEdit } from './storyboard-edit-sync.js';

export const NATIVE_TRANSCRIPT_POLICY = 'native-transcript-evidence-v2';
export function assertNativeRecognitionQuality(transcript:Transcript) {
  const suspect=transcript.segments.some(s=>(s.avg_logprob!==undefined&&s.avg_logprob < -1)
    ||(s.no_speech_prob!==undefined&&s.no_speech_prob > 0.6)
    ||(s.compression_ratio!==undefined&&s.compression_ratio > 2.4)
    ||s.words?.some(w=>w.probability < 0.2));
  if(suspect||(transcript.language&&transcript.language!=='zh')
    ||(transcript.language_probability!==undefined&&transcript.language_probability<0.5)) {
    throw new OriginalNativeMediaError('ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN','原声识别证据不足，需要核听原片；不代表模型口播一定错误，不会自动重生成视频',
      {stage:'native-transcript-validation',reviewRequired:true,validationPolicy:NATIVE_TRANSCRIPT_POLICY,
        actualText:transcript.text,transcriptSegmentsJson:JSON.stringify(transcript.segments)});
  }
}

export const LEGACY_ORIGINAL_EXECUTION_POLICY = 'saved-storyboard-native-v1';
export const ORIGINAL_EXECUTION_POLICY = 'saved-storyboard-native-v2';
export const COMPILED_ORIGINAL_EXECUTION_POLICY = 'saved-storyboard-native-v3';
export const originalExecutionPolicies = [LEGACY_ORIGINAL_EXECUTION_POLICY, ORIGINAL_EXECUTION_POLICY, COMPILED_ORIGINAL_EXECUTION_POLICY];
export function usesSavedCaptionPolicy(policy:string|undefined) {
  return policy===ORIGINAL_EXECUTION_POLICY||policy===COMPILED_ORIGINAL_EXECUTION_POLICY;
}
export const ORIGINAL_NATIVE_AUDIO = 'model-native';
export type NativeAudioDirection = {
  language: string; voiceover: boolean; soundEffects: boolean;
  performanceDirection: string; musicSuggestion: string;
  executionPolicy?: string;
};
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function clearAdaptationReviews(value: unknown, previous?: unknown): unknown {
  if (!record(value)) return value;
  const baseline = record(previous) ? previous : {};
  const source = record(baseline.referenceAdaptation) ? baseline.referenceAdaptation : undefined;
  const provided = record(value.referenceAdaptation) ? value.referenceAdaptation : undefined;
  const protectedFields = ['version', 'evidence', 'mechanisms', 'selected', 'alternatives', 'selectionReason'];
  if (provided && (!source || protectedFields.some(key => key in provided && digest(provided[key]) !== digest(source[key])))) {
    throw new HttpError(409, 'REFERENCE_ADAPTATION_SOURCE_CHANGED', '参考适配溯源不能通过手动脚本编辑修改，请重新分析并创作');
  }
  const { review: _review, ...adaptation } = source ? { ...source, ...provided } : {};
  return { ...value, ...(source ? { referenceAdaptation: adaptation } : {}),
    ...(Array.isArray(value.variants) ? { variants: value.variants.map((plan, index) => clearAdaptationReviews(plan, Array.isArray(baseline.variants) ? baseline.variants[index] : undefined)) } : {}) };
}

/** Hidden execution text is derived, never a second editable source of truth. */
export function compileSavedStoryboard<T>(value: T, previous?: unknown): T {
  if (previous !== undefined) value = clearAdaptationReviews(synchronizeStoryboardEdit(value, previous), previous) as T;
  if (!record(value)) return value;
  if (Array.isArray(value.variants)) return { ...value, variants: value.variants.map(plan => compileSavedStoryboard(plan)) } as T;
  if (!Array.isArray(value.shots)) return value;
  return { ...value, shots: value.shots.map(shot => record(shot) ? { ...shot, videoPrompt: shot.shotPlan ? shot.videoPrompt : typeof shot.visual === 'string' ? shot.visual.trim() : '' } : shot) } as T;
}

export function nativeAudioDirection(plan: OriginalPlan, options?: { language: string; voiceover: boolean; soundEffects: boolean }, executionPolicy = ORIGINAL_EXECUTION_POLICY): NativeAudioDirection {
  return { language: options?.language ?? 'zh-CN', voiceover: options?.voiceover !== false,
    soundEffects: options?.soundEffects !== false, executionPolicy,
    // Free-form plan directions can contain other scenes and dialogue. Never forward them to a new shot.
    performanceDirection: executionPolicy === LEGACY_ORIGINAL_EXECUTION_POLICY ? plan.performanceDirection ?? ''
      : 'Use one consistent, warm and expressive narrator. Speak conversationally, not as a robotic announcer. Use natural sentence stress and short pauses at punctuation. Do not rush, invent dialogue, change the scene or add on-screen text.',
    musicSuggestion: executionPolicy === LEGACY_ORIGINAL_EXECUTION_POLICY ? plan.musicSuggestion ?? ''
      : plan.musicSuggestion?.trim() ? 'Use subtle instrumental background music below the narrator. No lyrics, extra speech, new actions or scene changes.' : '' };
}

export function assertNativeTranscript(expected: string, actual: string) {
  // Sentence punctuation is ignorable; decimal points, signs and ratios are not.
  const normalize = (text: string) => text.normalize('NFKC').replace(/\s/gu,'').replace(/−/g, '-').replace(/(?<![0-9])[.:]|[.:](?![0-9])/g, '').replace(/[^\p{L}\p{N}\p{S}.+%/:‰‱⁄−-]/gu, '').toLowerCase();
  const wanted=normalize(expected),heard=normalize(actual);
  if (!wanted || wanted !== heard) {
    const mismatchKind=!wanted?'empty-script':!heard?'missing-content':heard.includes(wanted)?'extra-content':wanted.includes(heard)?'missing-content':'changed-content';
    const sha256=(text:string)=>createHash('sha256').update(text).digest('hex');
    throw new OriginalNativeMediaError('ORIGINAL_NATIVE_SCRIPT_MISMATCH', '模型原声转写与已确认口播不一致，需要核听原片；转写可能存在识别误差，不会替换原声或自动重新付费生成',
      {expectedText:expected,actualText:actual,mismatchKind,reviewRequired:true,
        expectedTextSha256:sha256(expected),actualTextSha256:sha256(actual),expectedLength:wanted.length,actualLength:heard.length});
  }
}
