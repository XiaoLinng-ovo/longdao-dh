import { recreationOptions } from './recreation-options.js';

export const adaptationPolicyVersion = 1;
export const adaptationMethods = ['hookPattern', 'pacing', 'demonstration', 'conversion'] as const;
export type AdaptationMethod = typeof adaptationMethods[number];
export const omissionReasons = ['time-budget', 'optional-expression', 'insufficient-evidence'] as const;
export type ContentAdaptation = {
  strategyVersion: number;
  sourceDurationSeconds: number | null;
  targetDurationSeconds: number;
  coreObjective: string;
  selectedFactIds: number[];
  retainedMethods: AdaptationMethod[];
  omittedMethods: Array<{ method: AdaptationMethod; reason: typeof omissionReasons[number] }>;
  actionOutline: Array<{ shotIndex: number; action: string }>;
};
export class ContentAdaptationError extends Error {
  readonly code = 'ORIGINAL_ADAPTATION_INVALID';
}
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export function trustedReferenceDuration(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 600 ? value : null;
}
export function contentBudget(targetDurationSeconds: number, settings?: unknown) {
  const options = settings === undefined ? undefined : recreationOptions(settings);
  const language = options?.language ?? 'zh-CN';
  return { strategyVersion: adaptationPolicyVersion, targetDurationSeconds, language, voiced: options?.voiceover !== false,
    maxCoreObjectives: targetDurationSeconds <= 6 ? 1 : targetDurationSeconds <= 15 ? 2 : 3,
    maxShots: targetDurationSeconds === 5 ? 1 : 45,
    speechSoftLimit: Math.floor(targetDurationSeconds * (language === 'en-US' ? 2.2 : 4)),
    textHardUnitsPerSecond: language === 'en-US' ? 2.5 : 5,
    textUnit: language === 'en-US' ? 'words' : 'characters' };
}
export function textUnits(text: string, language: string): number {
  return language === 'en-US' ? text.trim().split(/\s+/u).filter(Boolean).length : Array.from(text.replace(/\s/gu, '')).length;
}
export function validateShotReadingBudget(shot: { durationSeconds: number; voiceover: string; subtitle?: string }, index: number, settings?: unknown) {
  const budget = contentBudget(shot.durationSeconds, settings), limit = Math.floor(shot.durationSeconds * budget.textHardUnitsPerSecond);
  const unit = budget.language === 'en-US' ? '个单词' : '字';
  for (const [field, label] of [['voiceover', '口播'], ['subtitle', '字幕']] as const) {
    const count = textUnits(shot[field] ?? '', budget.language);
    if (count > limit) throw new ContentAdaptationError(`第 ${index + 1} 个镜头的${label}有 ${count} ${unit}，超出阅读预算；${shot.durationSeconds} 秒最多 ${limit} ${unit}，请精简${label}或延长时长`);
  }
}
export function validateContentAdaptation(value: unknown, shots: Array<{ durationSeconds: number; voiceover: string; subtitle?: string; factIds: number[] }>,
  factCount: number, settings?: unknown): ContentAdaptation {
  const target = shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
  const fail = (message: string): never => { throw new ContentAdaptationError(message); };
  if (!record(value) || value.strategyVersion !== adaptationPolicyVersion || value.targetDurationSeconds !== target ||
      !(value.sourceDurationSeconds === null || trustedReferenceDuration(value.sourceDurationSeconds) !== null) ||
      typeof value.coreObjective !== 'string' || !value.coreObjective.trim() || value.coreObjective.length > 300) {
    return fail('缺少有效的目标时长适配计划，请重新创作脚本');
  }
  const ids = value.selectedFactIds;
  const actual = new Set(shots.flatMap(shot => shot.factIds));
  if (!Array.isArray(ids) || !ids.length || ids.length > factCount || new Set(ids).size !== ids.length ||
      ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > factCount || !actual.has(id)) || actual.size !== ids.length) {
    return fail('适配计划的保留事实与实际分镜不一致，请重新核对');
  }
  const retained = value.retainedMethods, omitted = value.omittedMethods;
  if (!Array.isArray(retained) || !retained.length || retained.length > 4 || new Set(retained).size !== retained.length ||
      retained.some(method => !adaptationMethods.includes(method)) || !Array.isArray(omitted) || omitted.length > 4 ||
      omitted.some(item => !record(item) || !adaptationMethods.includes(item.method as AdaptationMethod) || !omissionReasons.includes(item.reason as typeof omissionReasons[number]))) {
    return fail('适配计划的借鉴方法或取舍原因无效');
  }
  const omittedKeys = omitted.map(item => (item as Record<string, unknown>).method);
  if (new Set([...retained, ...omittedKeys]).size !== 4 || retained.length + omitted.length !== 4) return fail('每项借鉴方法须明确保留或舍弃，不能重复或遗漏');
  const actions = value.actionOutline;
  if (!Array.isArray(actions) || actions.length !== shots.length || actions.some((item, index) => !record(item) || item.shotIndex !== index + 1 ||
      typeof item.action !== 'string' || !item.action.trim() || item.action.length > 400)) return fail('每个镜头须有一个连续主要动作的适配计划');
  for (const [index, shot] of shots.entries()) validateShotReadingBudget(shot, index, settings);
  return { strategyVersion: adaptationPolicyVersion, sourceDurationSeconds: value.sourceDurationSeconds as number | null,
    targetDurationSeconds: target, coreObjective: value.coreObjective.trim(), selectedFactIds: [...ids], retainedMethods: [...retained],
    omittedMethods: omitted.map(item => ({ method: item.method, reason: item.reason })),
    actionOutline: actions.map(item => ({ shotIndex: item.shotIndex, action: item.action.trim() })) };
}
export function requireContentAdaptation(plan: { adaptation?: ContentAdaptation }, version: unknown, expectedSourceDuration?: number | null) {
  if (version !== undefined && (version !== adaptationPolicyVersion || !plan.adaptation)) {
    throw new ContentAdaptationError('内容适配规则已变化或计划缺失，请重新创作并确认脚本；不会自动重新生成付费视频');
  }
  if (plan.adaptation && expectedSourceDuration !== undefined && plan.adaptation.sourceDurationSeconds !== expectedSourceDuration) {
    throw new ContentAdaptationError('参考时长与适配计划不一致，请重新创作脚本');
  }
}
