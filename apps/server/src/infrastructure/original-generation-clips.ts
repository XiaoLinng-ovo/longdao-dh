import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertVideoPlanDurations, videoClipDurations, VideoDurationError } from './ai-providers/video-duration.js';
import { OriginalPlanValidationError, validateOriginalPlan, type OriginalPlan, type OriginalShot, type ProductBrief } from './original-plan.js';
import type { GenerationClip } from './original-production-plan.js';

// Execution projection only: do not fabricate voice plans, verified controls or provider approvals.
export type PlannedGenerationClip = Pick<GenerationClip, 'order' | 'requestedDurationSeconds' | 'beats' | 'environmentId' | 'characterIds' | 'openingState' | 'endingState'> & {
  startSeconds: number; endSeconds: number;
};
export type VideoGenerationPlan = {
  version: 1; model: string; allowedDurationSeconds: number[];
  variants: { variantIndex: number; targetDurationSeconds: number; clips: PlannedGenerationClip[] }[];
  requestCount: number; totalRequestedSeconds: number; quoteStatus: 'not-requested'; sha256: string;
};

export function validateOriginalModelDurations(plans: OriginalPlan[], model: string): void {
  if (!model.trim()) throw new OriginalPlanValidationError('缺少实际视频模型，不能按通用时长规划生成片段');
  try { assertVideoPlanDurations(plans, model); }
  catch (error) {
    if (error instanceof VideoDurationError) throw new OriginalPlanValidationError(error.message + '。2-3秒是动作或景别节拍，不是独立生成请求；请保留故事、口播、卖点和视觉锚点，按合法时长重新规划片段。');
    throw error;
  }
}

export function compileVideoGenerationPlan(plans: OriginalPlan[], model: string): VideoGenerationPlan {
  validateOriginalModelDurations(plans, model);
  const variants = plans.map((plan, variantIndex) => {
    let cursor = 0;
    const clips = plan.shots.map((shot, index): PlannedGenerationClip => {
      const startSeconds = cursor, endSeconds = cursor + shot.durationSeconds;
      const beats = (plan.storyTimeline?.beats ?? []).filter(beat => beat.range.startSeconds < endSeconds && beat.range.endSeconds > startSeconds);
      cursor = endSeconds;
      return { order: index + 1, requestedDurationSeconds: shot.durationSeconds, startSeconds, endSeconds,
        environmentId: shot.productionContext?.environmentId ?? '', characterIds: [...new Set(beats.flatMap(beat => beat.characterIds))],
        openingState: beats[0]?.openingState ?? shot.visual, endingState: beats.at(-1)?.endingState ?? shot.action ?? shot.visual,
        beats: beats.map(beat => ({ storyBeatId: beat.id,
          sourceRange: { startSeconds: Math.max(startSeconds, beat.range.startSeconds) - startSeconds, endSeconds: Math.min(endSeconds, beat.range.endSeconds) - startSeconds },
          timelineRange: { startSeconds: Math.max(startSeconds, beat.range.startSeconds), endSeconds: Math.min(endSeconds, beat.range.endSeconds) },
          action: beat.action, camera: beat.camera })) };
    });
    return { variantIndex: variantIndex + 1, targetDurationSeconds: cursor, clips };
  });
  const value = { version: 1 as const, model, allowedDurationSeconds: videoClipDurations(model), variants,
    requestCount: variants.reduce((sum, variant) => sum + variant.clips.length, 0),
    totalRequestedSeconds: variants.reduce((sum, variant) => sum + variant.targetDurationSeconds, 0), quoteStatus: 'not-requested' as const };
  return { ...value, sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}

export function assertVideoGenerationPlan(value: unknown, plans: OriginalPlan[], model: string): void {
  const current = compileVideoGenerationPlan(plans, model);
  if (isDeepStrictEqual(value, current)) return;
  // Old confirmations stored the 12-second intersection. Accept only an otherwise identical
  // signed projection: never change any confirmed clip, model, request count or paid seconds.
  const { sha256: _hash, ...body } = current;
  const legacy = { ...body, allowedDurationSeconds: body.allowedDurationSeconds.filter(seconds => seconds <= 12) };
  if (!isDeepStrictEqual(value, { ...legacy, sha256: createHash('sha256').update(JSON.stringify(legacy)).digest('hex') })) {
    throw new OriginalPlanValidationError('视频模型、生成片段或时长在确认后已变化，请重新确认生成计划；未自动补长或提交视频');
  }
}

/** Regroup whole editorial shots locally; the model must not rewrite shared identity documents. */
export function regroupOriginalPlan(source: OriginalPlan, model: string, brief: ProductBrief, deliverySettings?: unknown): OriginalPlan | undefined {
  if (!source.creativeBible || !source.storyTimeline || source.shots.some(shot => shot.shotPlan)) return undefined;
  const allowed = new Set(videoClipDurations(model));
  const paths = new Map<number, OriginalShot[][]>([[source.shots.length, []]]);
  const merge = (group: OriginalShot[], index: number): OriginalShot => {
    const first = group[0];
    const { productionContext: _context, ...base } = first;
    const join = (field: keyof OriginalShot, separator = '；') => group.map(shot => shot[field]).filter(value => typeof value === 'string' && value).join(separator);
    return { ...base, index, durationSeconds: group.reduce((sum, shot) => sum + shot.durationSeconds, 0),
      visual: join('visual'), videoPrompt: join('videoPrompt'), voiceover: join('voiceover', ''),
      subtitle: join('subtitle', ''), sellingPoint: [...new Set(group.map(shot => shot.sellingPoint).filter(Boolean))].join('；'),
      factIds: [...new Set(group.flatMap(shot => shot.factIds))],
      ...Object.fromEntries(['action', 'camera', 'analysis', 'performance', 'delivery', 'soundEffect'].map(field => [field, join(field as keyof OriginalShot)])) };
  };
  // Dynamic programming avoids a greedy merge leaving a final unsupported three-second request.
  for (let start = source.shots.length - 1; start >= 0; start--) {
    let seconds = 0;
    for (let end = start + 1; end <= source.shots.length; end++) {
      seconds += source.shots[end - 1].durationSeconds;
      if (seconds > Math.max(...allowed)) break;
      if (!allowed.has(seconds) || !paths.has(end)) continue;
      const group = source.shots.slice(start, end);
      const environments = new Set(group.map(shot => shot.productionContext?.environmentId));
      if (environments.size !== 1 || environments.has(undefined)) continue;
      const shot = merge(group, 1);
      if (shot.visual.length > 2000 || shot.videoPrompt.length > 4000 || shot.voiceover.length > 180 ||
        (shot.subtitle?.length ?? 0) > 500 || shot.sellingPoint.length > 500) continue;
      const path = [group, ...paths.get(end)!];
      if (!paths.has(start) || path.length < paths.get(start)!.length) paths.set(start, path);
    }
  }
  const groups = paths.get(0);
  if (!groups) return undefined;
  try {
    const result = validateOriginalPlan({ ...source, continuityContracts: [], shots: groups.map((group, index) => merge(group, index + 1)) },
      brief, '', [], source.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0), deliverySettings);
    assertReplannedContent(source, result);
    validateOriginalModelDurations([result], model);
    return result;
  } catch (error) {
    if (error instanceof OriginalPlanValidationError || error instanceof Error && 'code' in error && error.code === 'ORIGINAL_PLAN_INVALID') return undefined;
    throw error;
  }
}

/** During boundary repair, shared creative documents are authoritative server-owned inputs. */
export function inheritRepairProduction(value: unknown, source: OriginalPlan): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return { ...value, ...(source.creativeBible ? { creativeBible: structuredClone(source.creativeBible) } : {}),
    ...(source.storyTimeline ? { storyTimeline: structuredClone(source.storyTimeline) } : {}) };
}

export function assertReplannedContent(source: OriginalPlan, next: OriginalPlan): void {
  const joined = (plan: OriginalPlan, field: 'voiceover' | 'subtitle') => plan.shots.map(shot => shot[field] ?? '').join('').replace(/\s/gu, '');
  const facts = (plan: OriginalPlan) => [...new Set(plan.shots.flatMap(shot => shot.factIds))].sort((a, b) => a - b);
  if (joined(source, 'voiceover') !== joined(next, 'voiceover') || joined(source, 'subtitle') !== joined(next, 'subtitle')
    || !isDeepStrictEqual(facts(source), facts(next)) || (source.creativeBible && !isDeepStrictEqual(source.creativeBible, next.creativeBible))
    || (source.storyTimeline && !isDeepStrictEqual(source.storyTimeline, next.storyTimeline))) {
    throw new OriginalPlanValidationError('时长修复只能重新安排生成片段，必须完整保留原口播、字幕、卖点、CreativeBible和StoryTimeline，不得丢内容、换背景或改人物；无法安全分段时请提示人工调整');
  }
  const speechBoundaries = new Set<number>([0]);
  let speechCursor = 0;
  for (const shot of source.shots) {
    const text = shot.voiceover.replace(/\s/gu, '');
    for (let i = 0; i < text.length; i++) if (/[。！？.!?]/u.test(text[i])) speechBoundaries.add(speechCursor + i + 1);
    speechCursor += text.length;
    speechBoundaries.add(speechCursor);
  }
  let seconds = 0;
  speechCursor = 0;
  for (const shot of next.shots) {
    seconds += shot.durationSeconds;
    speechCursor += shot.voiceover.replace(/\s/gu, '').length;
    if (!speechBoundaries.has(speechCursor) || (source.storyTimeline && !source.storyTimeline.beats.some(beat => Math.abs(beat.range.endSeconds - seconds) < .001))) {
      throw new OriginalPlanValidationError('重新分段不能截断原口播句子或故事动作节拍，请选择合法时长与完整动作的共同边界');
    }
  }
}
