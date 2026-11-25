import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../infrastructure/ai-providers/types.js';
import { OriginalPlanValidationError, originalPrompt, type OriginalPlan } from '../infrastructure/original-plan.js';
import { extractStructuredOutput } from './generation-output.js';
import { FissionFactError } from '../infrastructure/fission-facts.js';
import { recreationDirections, recreationPolicy } from '../infrastructure/recreation-policy.js';
import { recreationOptions } from '../infrastructure/recreation-options.js';
import { ContentAdaptationError } from '../infrastructure/original-adaptation.js';

// Request one complete version at a time; never pad missing scripts with templates.
export async function generateOriginalPlans(provider: AiProvider, input: AiGenerateInput, count: number, existing: OriginalPlan[] = [], onVersion?: (index: number) => Promise<void>, onCompleted?: (variants: unknown[]) => Promise<void>, auditCandidate?: (candidate: unknown, index: number) => Promise<OriginalPlan>, pending?: unknown, clearPending?: () => Promise<void>): Promise<AiGenerateResult> {
  if (!Number.isSafeInteger(count) || count < 1) throw new OriginalPlanValidationError('原创生成数量须为正整数');
  const policy = input.parameters.recreationPolicy === undefined ? undefined : recreationPolicy(input.parameters.recreationPolicy, count);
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
    if (input.parameters.recreationOptions !== undefined) {
      const options = recreationOptions(input.parameters.recreationOptions);
      if(options.language==='en-US'){
        prompt.systemPrompt=prompt.systemPrompt.replaceAll('每秒最多6字','每秒最多3个英文单词');
        promptData.instructions=String(promptData.instructions).replaceAll('每秒最多6字','每秒最多3个英文单词');
      }
      promptData.deliverySettings = { durationSeconds: options.durationSeconds, aspectRatio: options.aspectRatio,
        targetPlatform: options.targetPlatform, language: options.language, voiceover: options.voiceover };
      promptData.deliveryInstruction = '口播、字幕、标题和发布文案必须使用所选语言（zh-CN简体中文、en-US英语、ja-JP日语）；技术画面描述可用中文。根据发布平台设计开场、节奏、文案和行动引导，平台选择不代表自动发布。构图适配目标画幅，主体置于中部安全区。关闭配音时voiceover仍必须提供完整字幕文本，不写依赖声音的剧情。品牌图片由后期叠加，视频模型不得绘制或猜测商标。';
    }
    if (policy) {
      const direction = recreationDirections[policy.variants[variants.length]];
      promptData.recreationDirection = { ...direction, instruction: '本版优先落实此变化；同一方向的不同版本也不得重复创意。不得突破主体一致性、已确认事实或禁止内容约束。' };
    }
    if (auditCandidate) promptData.appearanceInstruction = '可用真实商品参考图确认直观外观。在分镜或画面提示词中，如无必要或色名不明确，写“商品外观与参考图保持一致”，不猜色名或型号。口播字幕中不要增加任何未经确认、影响购买判断的外观商品主张。';
    if (Array.isArray(input.parameters.requiredFacts) && input.parameters.requiredFacts.length) {
      promptData.requiredFacts = input.parameters.requiredFacts;
      promptData.requiredFactsInstruction = '每一版成稿都必须通过口播、字幕或可观察的分镜体现每项必写卖点。按三级营销表达标准允许主观赞美和修辞，不得将必写卖点扩展成虚构参数、交易信息或确定性效果保证。';
    }
    prompt.userPrompt = JSON.stringify(promptData);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (pending !== undefined && auditCandidate) {
        const saved = pending;
        pending = undefined;
        try { candidate = await auditCandidate(saved, variants.length); }
        catch (error) {
          if (!(error instanceof FissionFactError || error instanceof OriginalPlanValidationError || error instanceof ContentAdaptationError)) throw error;
          await clearPending?.();
          feedback = error.message;
          continue;
        }
        output = { resumed: true };
        break;
      }
      result = await provider.generate({ ...input, parameters: { ...parameters, ...prompt, ...(feedback ? { userPrompt: JSON.stringify({ ...promptData, validationFeedback: feedback }) } : {}) } });
      if (typeof result.costAmountNumber === 'number') { cost += result.costAmountNumber; hasCost = true; }
      if (result.providerRequestId) requestIds.push(result.providerRequestId);
      if (result.status !== 'succeeded') return result;
      output = extractStructuredOutput(result);
      if (output) {
        candidate = Array.isArray(output.variants) ? output.variants[0] : output;
        if (auditCandidate) {
          try { candidate = await auditCandidate(candidate, variants.length); }
          catch (error) {
            if (!(error instanceof FissionFactError || error instanceof OriginalPlanValidationError || error instanceof ContentAdaptationError)) throw error;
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
