import type { CreativeMethod } from './original-plan.js';
import { isRecordLike, nonEmptyString } from '../workers/generation-output.js';

const methodDefaults: CreativeMethod = {
  hookPattern: '参考钩子未确认；根据目标用户需求设计新的开头，不声称来自原片。',
  pacing: '参考节奏未确认；按本次脚本和目标时长安排信息。',
  demonstration: '根据商品资料与参考图设计新的展示方式，不推断原片动作。',
  conversion: '结合已确认商品信息设计自然的行动引导，不承诺成交效果。',
  reusableTechniques: ['根据商品和用户要求独立创作'],
  avoidCopying: ['不照搬原人物身份、完整台词或标志性场景'],
};

export function referenceMethod(value: unknown): CreativeMethod {
  const method = isRecordLike(value) ? value : {};
  const text = (key: keyof CreativeMethod) => nonEmptyString(method[key]) ? String(method[key]).trim().slice(0, 1200) : methodDefaults[key];
  const list = (key: 'reusableTechniques' | 'avoidCopying') => {
    const values = Array.isArray(method[key]) ? method[key].filter(nonEmptyString).map(s => s.trim().slice(0, 500)).slice(0, 10) : [];
    return values.length ? values : [...methodDefaults[key]];
  };
  return { hookPattern: text('hookPattern') as string, pacing: text('pacing') as string,
    demonstration: text('demonstration') as string, conversion: text('conversion') as string,
    reusableTechniques: list('reusableTechniques'), avoidCopying: list('avoidCopying') };
}

function sourceRange(shot: Record<string, unknown>, duration: number) {
  const number = (value: unknown) => typeof value === 'number' ? value
    : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  let start = number(shot.sourceStartSeconds), end = number(shot.sourceEndSeconds);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    const range = typeof shot.timeRange === 'string' ? shot.timeRange.trim().match(/^(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?$/i) : null;
    if (range) { start = Number(range[1]); end = Number(range[2]); }
  }
  return Number.isFinite(duration) && duration > 0 && start >= 0 && end > start && end <= duration
    ? { sourceStartSeconds: start, sourceEndSeconds: end } : {};
}

// Reference observations are optional creative input, never source-cut instructions.
export function normalizeReferenceGuidance(value: unknown, duration: number): Record<string, unknown> {
  const raw = isRecordLike(value) ? value : {};
  const warnings: string[] = [];
  if (!isRecordLike(value)) warnings.push('REFERENCE_OUTPUT_UNAVAILABLE');
  const method = isRecordLike(raw.creativeMethod) ? raw.creativeMethod : {};
  const completeMethod = ['hookPattern', 'pacing', 'demonstration', 'conversion'].every(key => nonEmptyString(method[key]));
  if (!completeMethod) warnings.push('REFERENCE_METHOD_PARTIAL');
  const windowed=isRecordLike(raw.visualCoverage) && [1,2,3].includes(Number(raw.visualCoverage.version));
  const maximumShots=windowed?320:50;
  if(windowed&&Array.isArray(raw.shots)&&raw.shots.length>maximumShots)warnings.push('REFERENCE_SHOT_BUDGET_EXCEEDED');
  const shots = (Array.isArray(raw.shots) ? raw.shots : []).slice(0, maximumShots).filter(isRecordLike).flatMap(shot => {
    if (!nonEmptyString(shot.visual)) { warnings.push('REFERENCE_SHOT_VISUAL_MISSING'); return []; }
    const { sourceStartSeconds: _start, sourceEndSeconds: _end, ...observation } = shot;
    const range = sourceRange(shot, duration);
    if (range.sourceStartSeconds === undefined) warnings.push('REFERENCE_TIMING_UNAVAILABLE');
    return [{ ...observation, ...range, visual: shot.visual.trim(), sellingPoint: nonEmptyString(shot.sellingPoint) ? shot.sellingPoint.trim() : '', voiceover: '' }];
  });
  const usable = shots.length > 0 || ['scene', 'product', 'hook', 'direction'].some(key => nonEmptyString(raw[key])) || completeMethod;
  return { ...raw, shots, creativeMethod: referenceMethod(raw.creativeMethod), referenceAnalysis: {
    version: 1, status: !usable ? 'unavailable' : warnings.length ? 'partial' : 'available',
    basis: usable ? 'reference' : 'product-only', warnings: [...new Set(warnings)],
  } };
}

export function referenceFailureCanDegrade(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  if (/^REFERENCE_(?:REVIEW|LOOKUP|MODEL)_/.test(code) && !['REFERENCE_REVIEW_UNCERTAIN','REFERENCE_REVIEW_UNAVAILABLE'].includes(code)) return false;
  if (['GENERATION_TIMEOUT', 'GENERATION_WORKER_INTERRUPTED', 'REFERENCE_QUALITY_BLOCKED', 'REFERENCE_QUALITY_INSUFFICIENT'].includes(code)) return true;
  return /^(?:SHOT_MATCH_|CREATIVE_METHOD_|AI_ANALYSIS_|REFERENCE_(?:VALIDATION|EVIDENCE|DURATION|REVIEW|AUDIO|PROOFREAD|TRANSCRIPT|VISUAL)|TRANSCRIPT_|SPEECH_|VIDEO_FRAME_|VIDEO_ANALYSIS_|AI_PROVIDER_(?:TIMEOUT|FAILED|ERROR|NETWORK_ERROR|RETRYABLE_ERROR|EMPTY_CONTENT|UNAVAILABLE)|PROVIDER_(?:TIMEOUT|ERROR))/.test(code);
}
