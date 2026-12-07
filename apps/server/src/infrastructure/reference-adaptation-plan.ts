import { HttpError } from './http.js';
import { scriptQuoteMatcher } from './script-quote-evidence.js';
import { digest, record, text, selectReferenceAdaptation, type ReferenceAdaptationSelection } from './reference-expression-blueprint.js';

export type AdaptationBeatTrace = { beatId: string; mechanismIds: string[]; audienceChange: string; audioVisualRelation: string };
export type AdaptationReview = { subject: string; checks: { dimension: string; passed: boolean; reason: string; evidence: string[] }[] };
export type ReferenceAdaptationPlan = ReferenceAdaptationSelection & { timelineTrace: AdaptationBeatTrace[]; review?: AdaptationReview };
export const adaptationDimensions = ['referenceConnection', 'productTransformation', 'progression', 'audioVisualRelation', 'userIntent'] as const;
const invalid = (message: string): never => { throw new HttpError(409, 'REFERENCE_ADAPTATION_INVALID', message); };

// Include editable creative content, but exclude review metadata to avoid self-referential hashes.
export function adaptationSubject(plan: unknown): string {
  if (!record(plan)) return digest(null);
  const { referenceAdaptation, claimWarnings: _warnings, ...content } = plan;
  const { review: _review, ...adaptation } = record(referenceAdaptation) ? referenceAdaptation : {};
  return digest({ content, adaptation });
}
export function validateReferenceAdaptation(value: unknown, timeline: unknown, factCount: number): ReferenceAdaptationPlan | undefined {
  if (value === undefined) return undefined;
  if (!record(value) || value.version !== 1 || !record(value.evidence) || !Array.isArray(value.alternatives) || !record(timeline) || !Array.isArray(timeline.beats)) return invalid('参考适配缺少完整蓝图或创意时间线');
  const evidence = value.evidence;
  if (evidence.version !== 1 || !['available', 'partial'].includes(String(evidence.status)) || !Array.isArray(evidence.observations) || !evidence.observations.length || evidence.observations.length > 320 || !Array.isArray(evidence.limitations) || evidence.limitations.some(v => typeof v !== 'string' || v.length > 1200)) return invalid('参考证据快照无效');
  const ids = new Set<string>();
  for (const observation of evidence.observations) {
    if (!record(observation) || typeof observation.id !== 'string' || ids.has(observation.id) || typeof observation.text !== 'string' || !observation.text || observation.text.length > 2400 || !['visual','speech','narrative'].includes(String(observation.modality))) return invalid('参考观察无效');
    ids.add(observation.id);
  }
  const { fingerprint, ...body } = evidence;
  if (fingerprint !== digest(body)) return invalid('参考证据指纹不一致');
  const selectedIndex = value.alternatives.findIndex(c => digest(c) === digest(value.selected));
  const selection = selectReferenceAdaptation({ mechanisms: value.mechanisms, concepts: value.alternatives, selectedIndex, selectionReason: value.selectionReason }, evidence as unknown as ReferenceAdaptationSelection['evidence'], factCount);
  const beatIds = timeline.beats.map(beat => record(beat) ? beat.id : undefined);
  if (!Array.isArray(value.timelineTrace) || value.timelineTrace.length !== beatIds.length) return invalid('参考适配须关联全部成片节拍');
  const trace = value.timelineTrace.map((item): AdaptationBeatTrace => {
    if (!record(item) || !beatIds.includes(item.beatId) || !Array.isArray(item.mechanismIds) || item.mechanismIds.length > 12 || new Set(item.mechanismIds).size !== item.mechanismIds.length || item.mechanismIds.some(id => !selection.selected.mappings.some(m => m.mechanismId === id && m.decision !== 'omit'))) return invalid('时间线引用未知或已舍弃的参考机制');
    return { beatId: text(item.beatId, 'beatId', 80), mechanismIds: item.mechanismIds as string[], audienceChange: text(item.audienceChange, 'audienceChange'), audioVisualRelation: text(item.audioVisualRelation, 'audioVisualRelation') };
  });
  if (new Set(trace.map(item => item.beatId)).size !== beatIds.length || selection.selected.mappings.some(m => m.decision !== 'omit' && !trace.some(item => item.mechanismIds.includes(m.mechanismId)))) return invalid('保留或替换的参考机制没有落实到创意时间线');
  // A stored review is reusable only for byte-identical validated content; callers check subject below.
  const review = readAdaptationReview(value.review);
  return { ...selection, timelineTrace: trace, ...(review ? { review } : {}) };
}
function readAdaptationReview(value: unknown): AdaptationReview | undefined {
  if (!record(value) || typeof value.subject !== 'string' || !Array.isArray(value.checks) || value.checks.length !== adaptationDimensions.length) return undefined;
  const checks = value.checks;
  if (adaptationDimensions.some(d => checks.filter(c => record(c) && c.dimension === d).length !== 1) || checks.some(c => !record(c) || typeof c.passed !== 'boolean' || typeof c.reason !== 'string' || !c.reason.trim() || c.reason.length > 1200 || !Array.isArray(c.evidence) || !c.evidence.length || c.evidence.length > 5 || c.evidence.some(q => typeof q !== 'string' || !q.trim() || q.length > 500))) return undefined;
  return { subject: value.subject, checks: checks as AdaptationReview['checks'] };
}
export function readModelAdaptationReview(value: unknown, plan: unknown): AdaptationReview {
  const review = readAdaptationReview(record(value) ? { subject: adaptationSubject(plan), checks: adaptationDimensions.map(dimension => ({ dimension, ...(record(value[dimension]) ? value[dimension] : {}) })) } : null);
  // Evidence must quote editable script, not the blueprint or the model's own quality claims.
  const hasQuote = scriptQuoteMatcher(record(plan) ? { shots: plan.shots, storyTimeline: plan.storyTimeline } : null);
  if (!review || review.checks.some(c => c.evidence.some(q => !hasQuote(q)))) throw new HttpError(409, 'FISSION_FACT_CHECK_UNAVAILABLE', '参考适配审核缺少有效逐项结论或脚本原句证据');
  return review;
}
export const referenceTimelineInstruction = '以referenceAdaptation.selected为主要创意输入，按参考表达关系适配当前商品，不是换商品名称或固定广告五段式。先设计成片StoryTimeline的信息变化、动作与画面口播关系，再编排shots的合法生成边界；节拍数量、节奏、机位、光线按参考证据、商品和用户要求选择，示例数量及medium/static不是默认风格。允许铺垫、对照、揭示、幽默、反转、感官特写或长镜头，但不机械加入。输出timelineTrace数组，每个storyTimeline.beats.id恰好一项：{beatId,mechanismIds:[保留或替换的机制编号],audienceChange:观众在此处新知道或感受到什么,audioVisualRelation:画面与口播是补充/对照/揭示/独立展示的具体关系}。每个保留或替换机制至少落实一次；过渡节拍可无机制。原片时间只用于取证，不能当作成片时间。';
export function targetedRepair(previousDraft: unknown, issues: string[], protectedRequirements: unknown) {
  return { previousDraft, issues, protectedRequirements, allowedChanges: '仅修复列明问题及其直接依赖，保留未受影响的参考机制、已确认事实、用户要求、商品身份、必写项和目标时长；返回完整脚本，不回退为模板或只返回补丁。' };
}
