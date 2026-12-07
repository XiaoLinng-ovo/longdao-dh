import type { OriginalPlan } from './original-plan.js';
import { scriptQuoteMatcher } from './script-quote-evidence.js';

export const benefitImprovementPrefix = '卖点强化建议：';
export const requirementReviewInstruction = '当required非空时，额外返回requiredBenefitReview数组，每条原始要求一项：{requirementIndex:从1开始的整数,coverage:"explicit|implicit|missing",highlighted:boolean,reason:"具体原因与修复建议",evidence:[{shotIndex:从1开始的整数,field:"voiceover|subtitle|visual",quote:"逐字引用当前镜头原句"}]}。并列卖点须逐项理解，在reason说明未落实的子项。explicit表示观众能明确感知要求，implicit表示只有相关特征或模糊暗示；不能凭sellingPoint或事实编号判定覆盖。highlighted判断是否在成片形成清晰重点，不要求开头结尾都出现，不按字面词语匹配。部分子项未表达时不能给整体explicit；完全遗漏写missing并在issues说明。implicit或重点偏弱仅作非阻断优化建议，不写issues，不因其设置approved:false。普通卖点资料待核实和表达强度是不同维度，不把缺少资料当作未表达。不要改写脚本。';

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function benefitReviewWarnings(value: unknown, required: string[], plan: OriginalPlan): string[] {
  // Older audit models may omit advisory fields; never turn that into INVALID.
  if (!required.length) return [];
  const incomplete = ['卖点核对提示：逐项表达核对格式或引文不完整，建议核对本次要求的成片表达'];
  if (!Array.isArray(value) || value.length !== required.length) return incomplete;
  const seen = new Set<number>();
  const warnings: string[] = [];
  for (const item of value) {
    if (!record(item) || !Number.isInteger(item.requirementIndex) || Number(item.requirementIndex) < 1 || Number(item.requirementIndex) > required.length || seen.has(Number(item.requirementIndex)) ||
        !['explicit', 'implicit', 'missing'].includes(String(item.coverage)) || typeof item.highlighted !== 'boolean' ||
        typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 1000 || !Array.isArray(item.evidence) || item.evidence.length > 10) return incomplete;
    seen.add(Number(item.requirementIndex));
    for (const quote of item.evidence) {
      if (!record(quote) || !Number.isInteger(quote.shotIndex) || Number(quote.shotIndex) < 1 ||
          !['voiceover', 'subtitle', 'visual'].includes(String(quote.field)) || typeof quote.quote !== 'string' || !quote.quote.trim() || quote.quote.length > 2000) return incomplete;
      const text = plan.shots[Number(quote.shotIndex) - 1]?.[quote.field as 'voiceover' | 'subtitle' | 'visual'];
      if (typeof text !== 'string' || !scriptQuoteMatcher(text)(quote.quote)) return incomplete;
    }
    if (item.coverage !== 'missing' && !item.evidence.length) return incomplete;
    if (item.coverage !== 'explicit' || !item.highlighted) {
      warnings.push((benefitImprovementPrefix + '第' + item.requirementIndex + '项“' + required[Number(item.requirementIndex) - 1] + '”：' + item.reason).slice(0, 400));
    }
  }
  return warnings;
}

export function benefitImprovementWarnings(plan: OriginalPlan): string[] {
  return (plan.claimWarnings ?? []).filter(warning => warning.startsWith(benefitImprovementPrefix));
}
