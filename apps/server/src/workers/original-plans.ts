import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../infrastructure/ai-providers/types.js';
import { OriginalPlanValidationError, originalPrompt, type OriginalPlan } from '../infrastructure/original-plan.js';
import { extractStructuredOutput } from './generation-output.js';

// Request one complete version at a time; never pad missing scripts with templates.
export async function generateOriginalPlans(provider: AiProvider, input: AiGenerateInput, count: number, existing: OriginalPlan[] = [], onVersion?: (index: number) => Promise<void>): Promise<AiGenerateResult> {
  if (!Number.isSafeInteger(count) || count < 1) throw new OriginalPlanValidationError('原创生成数量须为正整数');
  const variants: unknown[] = existing.slice(0, count);
  let result: AiGenerateResult = { status: 'succeeded' };
  let cost = 0, hasCost = false, formatRetries = 0;
  const requestIds: string[] = [];
  while (variants.length < count) {
    await onVersion?.(variants.length + 1);
    const parameters = { ...input.parameters, count: 1, variantIndex: variants.length + 1, existingStoryboards: variants };
    let output: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      result = await provider.generate({ ...input, parameters: { ...parameters, ...originalPrompt(input.taskType, parameters) } });
      if (typeof result.costAmountNumber === 'number') { cost += result.costAmountNumber; hasCost = true; }
      if (result.providerRequestId) requestIds.push(result.providerRequestId);
      if (result.status !== 'succeeded') return result;
      output = extractStructuredOutput(result);
      if (output) break;
      if (attempt === 0) formatRetries++;
    }
    // Keep the raw failure for diagnosis. Persistence reports a JSON error, not a count error.
    if (!output) return result;
    variants.push(Array.isArray(output.variants) ? output.variants[0] : output);
  }
  const structured = input.taskType === 'batch-fission' || count > 1
    ? { ...(input.taskType === 'storyboard' ? variants[0] as Record<string, unknown> : {}), variants }
    : variants[0] as Record<string, unknown>;
  return { ...result, outputReferences: { ...result.outputReferences, structured },
    ...(hasCost ? { costAmountNumber: cost } : {}),
    metadata: { ...result.metadata, reusedStoryboardCount: Math.min(existing.length, count), generatedStoryboardCount: count - Math.min(existing.length, count), formatRetries, providerRequestIds: requestIds } };
}
