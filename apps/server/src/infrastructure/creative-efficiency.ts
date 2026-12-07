import type { OriginalPlan } from './original-plan.js';
import { isDeepStrictEqual } from 'node:util';

// Remove only compiler projections and review metadata, never authored content.
export function compactCreativePlan(plan: OriginalPlan) {
  const { claimWarnings: _warnings, shots, referenceAdaptation, ...content } = plan;
  return { ...content, shots: shots.map(shot => {
    const { productionContext: _context, globalVisualAnchor: _anchor, ...authored } = shot;
    // Director videoPrompt is a JSON encoding of shotPlan, not an independent instruction.
    if (shot.shotPlan) {
      try {
        if (isDeepStrictEqual(JSON.parse(shot.videoPrompt), shot.shotPlan)) {
          const { videoPrompt: _prompt, ...rest } = authored;
          return rest;
        }
      } catch { /* Legacy free-text prompts remain part of the audit. */ }
    }
    return authored;
  }), ...(referenceAdaptation ? { referenceAdaptation: {
    version: referenceAdaptation.version, evidence: referenceAdaptation.evidence,
    mechanisms: referenceAdaptation.mechanisms, selected: referenceAdaptation.selected,
    timelineTrace: referenceAdaptation.timelineTrace,
  } } : {}) };
}

export const efficientCreativeInstruction = '优先一次完成符合用户目标时长的完整脚本；内容较长不构成拒绝原因。不为主观润色或一般卖点提醒反复重写整稿。'
  + '遇到缺少认证、工艺或客观参数依据，不编造、不悄悄删除必写项，也不指望反复改稿产生依据；在审核中明确指出需要用户补充的资料。';
