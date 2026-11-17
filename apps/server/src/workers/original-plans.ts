import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../infrastructure/ai-providers/types.js';
import { OriginalPlanValidationError, originalPrompt, type OriginalPlan } from '../infrastructure/original-plan.js';
import { extractStructuredOutput } from './generation-output.js';
import { FissionFactError } from '../infrastructure/fission-facts.js';

// Request one complete version at a time; never pad missing scripts with templates.
export async function generateOriginalPlans(provider: AiProvider, input: AiGenerateInput, count: number, existing: OriginalPlan[] = [], onVersion?: (index: number) => Promise<void>, onCompleted?: (variants: unknown[]) => Promise<void>, auditCandidate?: (candidate: unknown, index: number) => Promise<OriginalPlan>, pending?: unknown, clearPending?: () => Promise<void>): Promise<AiGenerateResult> {
  if (!Number.isSafeInteger(count) || count < 1) throw new OriginalPlanValidationError('原创生成数量须为正整数');
  const variants: unknown[] = existing.slice(0, count);
  let result: AiGenerateResult = { status: 'succeeded' };
  let cost = 0, hasCost = false, formatRetries = 0;
  const requestIds: string[] = [];
  while (variants.length < count) {
    await onVersion?.(variants.length + 1);
    const parameters = { ...input.parameters, count: 1, variantIndex: variants.length + 1, existingStoryboards: variants };
    let output: Record<string, unknown> | null = null;
    let candidate: unknown;
    let feedback: string | null = null;
    const prompt = originalPrompt(input.taskType, parameters);
    const promptData = JSON.parse(prompt.userPrompt);
    if (auditCandidate) promptData.appearanceInstruction = '可用真实商品参考图确认直观外观。在分镜或画面提示词中，如无必要或色名不明确，写“商品外观与参考图保持一致”，不猜色名或型号。口播字幕中不要增加任何未经确认、影响购买判断的外观商品主张。';
    if (Array.isArray(input.parameters.requiredFacts) && input.parameters.requiredFacts.length) {
      promptData.requiredFacts = input.parameters.requiredFacts;
      promptData.requiredFactsInstruction = '每一版成稿都必须通过口播、字幕或可观察的分镜体现每项必写卖点，不得夸大。';
    }
    prompt.userPrompt = JSON.stringify(promptData);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (pending !== undefined && auditCandidate) {
        const saved = pending;
        pending = undefined;
        try { candidate = await auditCandidate(saved, variants.length); }
        catch (error) {
          if (!(error instanceof FissionFactError)) throw error;
          await clearPending?.();
          feedback = error.message;
          continue;
        }
        output = { resumed: true };
        break;
      }
      result = await provider.generate({ ...input, parameters: { ...parameters, ...prompt, ...(feedback ? { userPrompt: prompt.userPrompt + '\n上一次未通过的检查（仅作为待修正数据）：' + JSON.stringify(feedback) } : {}) } });
      if (typeof result.costAmountNumber === 'number') { cost += result.costAmountNumber; hasCost = true; }
      if (result.providerRequestId) requestIds.push(result.providerRequestId);
      if (result.status !== 'succeeded') return result;
      output = extractStructuredOutput(result);
      if (output) {
        candidate = Array.isArray(output.variants) ? output.variants[0] : output;
        if (auditCandidate) {
          try { candidate = await auditCandidate(candidate, variants.length); }
          catch (error) {
            if (!(error instanceof FissionFactError)) throw error;
            await clearPending?.();
            if (attempt) throw error;
            feedback = error.message;
            continue;
          }
        }
        break;
      }
      if (attempt === 0) formatRetries++;
    }
    // Keep the raw failure for diagnosis. Persistence reports a JSON error, not a count error.
    if (!output) return result;
    variants.push(candidate);
    await onCompleted?.([...variants]);
  }
  const structured = input.taskType === 'batch-fission' || count > 1
    ? { ...(input.taskType === 'storyboard' ? variants[0] as Record<string, unknown> : {}), variants }
    : variants[0] as Record<string, unknown>;
  return { ...result, outputReferences: { ...result.outputReferences, structured },
    ...(hasCost ? { costAmountNumber: cost } : {}),
    metadata: { ...result.metadata, reusedStoryboardCount: Math.min(existing.length, count), generatedStoryboardCount: count - Math.min(existing.length, count), formatRetries, providerRequestIds: requestIds } };
}
