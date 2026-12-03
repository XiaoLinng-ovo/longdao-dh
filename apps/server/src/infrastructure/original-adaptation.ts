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
    maxShots: 45,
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
type AdaptationShot = { durationSeconds: number; voiceover: string; subtitle?: string; factIds: number[];
  visual?: string; videoPrompt?: string };
type OmissionReason = typeof omissionReasons[number];
const enumKey = (value: unknown): string => typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s_-]+/gu, '') : '';
const methodAliases: Record<string, AdaptationMethod> = {
  hookpattern: 'hookPattern', hook: 'hookPattern', opening: 'hookPattern', '开头': 'hookPattern', '开头方式': 'hookPattern',
  pacing: 'pacing', pace: 'pacing', rhythm: 'pacing', '节奏': 'pacing',
  demonstration: 'demonstration', demo: 'demonstration', showcase: 'demonstration', '展示': 'demonstration', '展示方法': 'demonstration',
  conversion: 'conversion', cta: 'conversion', calltoaction: 'conversion', '转化': 'conversion', '转化引导': 'conversion',
};
const reasonAliases: Record<string, OmissionReason> = {
  timebudget: 'time-budget', timelimit: 'time-budget', timeconstraint: 'time-budget', '时长限制': 'time-budget',
  optionalexpression: 'optional-expression', optional: 'optional-expression', nonessential: 'optional-expression', '非必要表达': 'optional-expression',
  insufficientevidence: 'insufficient-evidence', lackofevidence: 'insufficient-evidence', noevidence: 'insufficient-evidence', '证据不足': 'insufficient-evidence',
};
const adaptationMethod = (value: unknown): AdaptationMethod | undefined => Object.hasOwn(methodAliases, enumKey(value)) ? methodAliases[enumKey(value)] : undefined;
const omissionReason = (value: unknown): OmissionReason => Object.hasOwn(reasonAliases, enumKey(value)) ? reasonAliases[enumKey(value)] : 'optional-expression';
const boundedText = (value: unknown, max: number): string => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];

export function sanitizeAdaptationData(value: unknown, shots: AdaptationShot[]): ContentAdaptation {
  if (!shots.length) throw new ContentAdaptationError('核心分镜为空，无法建立内容适配计划');
  const data = record(value) ? value : {};
  const retained = [...new Set(list(data.retainedMethods).map(item => adaptationMethod(record(item) ? item.method : item))
    .filter((method): method is AdaptationMethod => method !== undefined))];
  const omitted = new Map<AdaptationMethod, OmissionReason>();
  for (const item of list(data.omittedMethods)) {
    const method = adaptationMethod(record(item) ? item.method : item);
    if (method && !omitted.has(method)) omitted.set(method, omissionReason(record(item) ? item.reason : undefined));
  }
  if (!retained.length) retained.push(!omitted.has('demonstration') ? 'demonstration' : adaptationMethods.find(method => !omitted.has(method)) ?? 'demonstration');
  const actions = list(data.actionOutline);
  // Rebuild derived metadata from the validated shots; never rewrite the script or invent product facts.
  return {
    strategyVersion: adaptationPolicyVersion,
    sourceDurationSeconds: trustedReferenceDuration(typeof data.sourceDurationSeconds === 'string' && data.sourceDurationSeconds.trim()
      ? Number(data.sourceDurationSeconds) : data.sourceDurationSeconds),
    targetDurationSeconds: shots.reduce((sum, shot) => sum + shot.durationSeconds, 0),
    coreObjective: boundedText(data.coreObjective, 300) || boundedText(shots[0].visual, 300) || '展示已确认的商品内容',
    selectedFactIds: [...new Set(shots.flatMap(shot => shot.factIds))],
    retainedMethods: retained,
    omittedMethods: adaptationMethods.filter(method => !retained.includes(method))
      .map(method => ({ method, reason: omitted.get(method) ?? 'optional-expression' })),
    actionOutline: shots.map((shot, index) => {
      const indexed = actions.find(item => record(item) && Number(item.shotIndex) === index + 1);
      const positional = actions[index];
      const item = indexed ?? (record(positional) && positional.shotIndex === undefined ? positional : undefined);
      return { shotIndex: index + 1, action: boundedText(record(item) ? item.action : typeof positional === 'string' ? positional : undefined, 400)
        || boundedText(shot.visual, 400) || boundedText(shot.videoPrompt, 400) || '按当前分镜展示商品' };
    }),
  };
}

export function validateContentAdaptation(value: unknown, shots: AdaptationShot[], factCount: number, settings?: unknown): ContentAdaptation {
  const adaptation = sanitizeAdaptationData(value, shots);
  if (adaptation.selectedFactIds.some(id => !Number.isSafeInteger(id) || id < 1 || id > factCount)) {
    throw new ContentAdaptationError('实际分镜引用了无效的商品事实编号，请重新核对');
  }
  for (const [index, shot] of shots.entries()) validateShotReadingBudget(shot, index, settings);
  return adaptation;
}
export function requireContentAdaptation(plan: { adaptation?: ContentAdaptation }, version: unknown, expectedSourceDuration?: number | null) {
  if (version !== undefined && (version !== adaptationPolicyVersion || !plan.adaptation)) {
    throw new ContentAdaptationError('内容适配规则已变化或计划缺失，请重新创作并确认脚本；不会自动重新生成付费视频');
  }
  if (plan.adaptation && expectedSourceDuration !== undefined && plan.adaptation.sourceDurationSeconds !== expectedSourceDuration) {
    throw new ContentAdaptationError('参考时长与适配计划不一致，请重新创作脚本');
  }
}
