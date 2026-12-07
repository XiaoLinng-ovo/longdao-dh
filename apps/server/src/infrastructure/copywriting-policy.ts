import { createHash } from 'node:crypto';
import type { OriginalPlan } from './original-plan.js';
import { creativeAuditDimensions } from './fission-audit-contract.js';
import { scriptQuoteMatcher } from './script-quote-evidence.js';

// JSONB receipts reorder object keys. Keep embedded JSON prompts identical on replay.
export function copywritingJson(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical) : item && typeof item === 'object'
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : item;
  return JSON.stringify(canonical(value));
}

export const expressionPlanFields = ['audienceSituation', 'speaker', 'viewpoint', 'groundedObservation',
  'informationProgression', 'expressionPath', 'audioVisualDivision', 'variantDifference'] as const;
export type ExpressionPlan = Record<typeof expressionPlanFields[number], string>;

// Advisory planning must not turn an otherwise usable concept into a format failure.
export function readExpressionPlan(value: unknown): ExpressionPlan | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const plan = value as Record<string, unknown>;
  if (!expressionPlanFields.every(key => typeof plan[key] === 'string' && plan[key].trim() && plan[key].length <= 600)) return undefined;
  return Object.fromEntries(expressionPlanFields.map(key => [key, String(plan[key]).trim()])) as ExpressionPlan;
}

export const copywritingConceptPolicy = '【表达计划v1】商品事实边界与文案表现力分开处理。遵守已确认事实和用户明确的语言、风格、逐字保留要求，不等于写成泛泛夸赞。'
  + '每个concept增加expressionPlan，八项均为不超过600字的字符串：audienceSituation（谁在什么具体情境下看）、speaker（可信的说话身份，不假扮买家）、viewpoint（本片一个核心看法）、groundedObservation（由资料或可执行画面支持的具体观察，不从材质推断功效）、informationProgression（前后新增什么信息）、expressionPath（自然讲述路径，不套固定问句或硬卖模板）、audioVisualDivision（画面证明什么、口播补充什么）、variantDifference（相对其他方案的语义差异）。'
  + '计划不是商品事实证据，不写虚构使用经历、销量、他人评价、购买记录或效果保证。不强制俚语、夸张情绪、反问、催单或所有视频都快嘴。';

export const copywritingScriptPolicy = '【口播写作v1】先按所选表达计划组织整篇口播的观点与信息推进，再按语义和实际动作分配到镜头，不要逐镜独立拼广告金句。'
  + '不另输出完整口播副本；导演模式shotPlan.voiceover是唯一执行源。用具体但有依据的观察替代空泛赞美，不增加未经确认的商品事实或亲身体验。'
  + '句子要像指定身份在当前情境下会说的话，句式有变化但不为了去AI味硬塞口头禅。画面与口播互补，避免逐字解说画面已显而易见的动作；每段带来新信息，不重复同一个好看或喜欢。'
  + '优先用户明确风格与逐字保留要求；不可擅改用户锁定台词。纯展示、克制高级、慢节奏也可以自然具体，不强行痛点、冲突或成交。按所选语言与时长控制可读性，不以加速朗读塞下超量台词。'
  + '关闭配音时仅改善字幕表达和视觉信息顺序，不添加旁白或依赖声音的情节。表达计划缺失时在本次写作中完成这些决策，不额外请求计划。';

export const copywritingAuditPolicy = '【文案评审v1】复用creativeReview七项，不新增格式字段：hook检查具体观察与继续看的理由；benefitConnection检查有依据的核心观点与用户利益；demonstration检查画面与文字互补；spokenNaturalness检查说话身份、自然句式及是否空泛广告腔；rhythm检查信息递进、重复与实际时长下可读性；platformFit检查用户风格、语言、情境及配音开关；distinctness检查与previousPlans的语义差异而非换词。'
  + '不以AI味分数、禁词命中或缺少某个固定句式判定。每个不通过项reason写清具体位置、问题和可执行修改建议，evidence引用本稿实际内容，不伪造更好版本作为引文。'
  + '用户明确要求逐字保留的台词不因文风偏好判为不通过；事实与时长问题仍按原规则检查。无配音时评字幕，不要求补旁白；无其他版本时distinctness通过。'
  + '文案结论仅用于有限定向优化，不写入issues或否决approved，不因不够刺激、没催单、没有俚语而拒绝。不得建议补编个人经历、价格、效果、他人评价或客观参数。';

export const copywritingRepairPolicy = '只修改有证据的文案问题，保留已确认事实、用户指定台词、语言、总时长、视觉锚点、动作及连续性。'
  + '优先只改口播、字幕和对应语气，不因文案建议重写整套场景或商品；改后仍须接受事实、时长及执行审核，不沿用旧审核结论。';

type CopywritingIssue = { dimension: typeof creativeAuditDimensions[number]; reason: string; evidence: string[] };
// Reviews are server-owned and request-local. Model JSON and old saved warnings cannot forge them.
const reviews = new WeakMap<object, { fingerprint: string; issues: CopywritingIssue[] }>();
const subject = (plan: OriginalPlan) => createHash('sha256').update(JSON.stringify({ shots: plan.shots, storyTimeline: plan.storyTimeline })).digest('hex');

export function recordCopywritingReview(plan: OriginalPlan, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const review = value as Record<string, unknown>;
  const hasQuote = scriptQuoteMatcher({ shots: plan.shots, storyTimeline: plan.storyTimeline });
  const issues: CopywritingIssue[] = [];
  for (const dimension of creativeAuditDimensions) {
    const item = review[dimension] as Record<string, unknown> | undefined;
    if (!item || typeof item.passed !== 'boolean' || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 1200 ||
      !Array.isArray(item.evidence) || !item.evidence.length || item.evidence.length > 5 ||
      item.evidence.some(quote => typeof quote !== 'string' || quote.length > 500 || !hasQuote(quote))) return;
    if (!item.passed) issues.push({ dimension, reason: item.reason, evidence: item.evidence as string[] });
  }
  reviews.set(plan, { fingerprint: subject(plan), issues });
}

export function copywritingIssues(plan: OriginalPlan): CopywritingIssue[] {
  const review = reviews.get(plan);
  return review?.fingerprint === subject(plan) ? review.issues : [];
}

export function transferCopywritingReview(from: OriginalPlan, to: OriginalPlan): void {
  const review = reviews.get(from);
  if (review?.fingerprint === subject(from) && subject(from) === subject(to)) reviews.set(to, review);
}
