export const recreationStrategies = ['structure', 'scene', 'opening', 'expression'] as const;
export type RecreationStrategy = typeof recreationStrategies[number];
export type RecreationPolicy = { version: 1; variants: RecreationStrategy[] };

export function recreationPolicy(value: unknown, count: number): RecreationPolicy {
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error('版本策略数量须为 1 至 100');
  if (value === undefined) return { version: 1, variants: Array.from({ length: count }, () => 'structure') };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('版本策略格式无效');
  const p = value as Record<string, unknown>;
  if (Object.keys(p).some(key => !['version', 'variants'].includes(key)) || p.version !== 1 || !Array.isArray(p.variants) ||
      p.variants.length !== count || p.variants.some(strategy => !recreationStrategies.includes(strategy as RecreationStrategy))) {
    throw new Error('版本策略须与版数一致，且只能选择结构借鉴、场景变化、开头变化或表达变化');
  }
  return { version: 1, variants: [...p.variants] as RecreationStrategy[] };
}

export function sameRecreationPolicy(a: unknown, b: unknown, count: number): boolean {
  try { return JSON.stringify(recreationPolicy(a, count)) === JSON.stringify(recreationPolicy(b, count)); }
  catch { return false; }
}

export const referenceStylePolicy = '参考风格约束：默认保留参考视觉观察中明确支持的时代感、服饰类型、环境美术和表演基调，并适配目标商品；古风参考不能仅借用抽象结构后擅自变成现代居家、旅行箱或办公广告。'
  + '不照搬指不复制原片人物身份、原句、品牌、具体布景和构图，不等于丢弃古风等整体视觉风格。商品参考图约束商品本身，不覆盖视频参考的环境与服饰风格。'
  + '未观察到的时代、服饰与场景细节保持未知，不臆造朝代或历史真实性。用户明确要求更换风格时遵从该要求；场景变化策略允许改变环境，但不自动等于更换时代和服饰风格。必要的风格取舍须在映射中说明明确用户要求或商品展示冲突，不能仅以重新设计、商品不同或缺少功效资料为由丢弃风格。';

export const recreationDirections: Record<RecreationStrategy, { label: string; preserve: string; change: string }> = {
  structure: { label: '结构借鉴', preserve: '开头功能、信息顺序、节奏，以及参考观察支持的时代感、服饰类型和环境美术风格', change: '重新创作商品口播与具体动作、布景和构图，不复制原片人物身份；保留整体视觉风格不属于照搬' },
  scene: { label: '场景变化', preserve: '主体外观与已确认事实', change: '优先改变背景、使用场景和环境，不能虚构新的功效或用途' },
  opening: { label: '开头变化', preserve: '主体、事实范围与主要展示内容', change: '优先改变首镜、开场句和切入角度，不夸大事实' },
  expression: { label: '表达变化', preserve: '主体外观、已确认事实与禁止内容', change: '优先改变语气、叙述顺序和演示组合，不新增商品主张' },
};

// Immutable task inputs only; no reference transcript, secrets or provider configuration.
export function recreationSnapshot(parameters: Record<string, unknown>) {
  assertRecreationOptionBinding(parameters);
  const count = Number(parameters.recreationVariantCount ?? parameters.count);
  return {
    version: 1, policy: recreationPolicy(parameters.recreationPolicy, count),
    variantCount: count, sourceAssetId: parameters.sourceAssetId, productBriefRevision: parameters.productBriefRevision,
    durationSeconds: parameters.durationSeconds, size: parameters.size,
    ...(parameters.adaptationPolicyVersion!==undefined?{adaptationPolicyVersion:parameters.adaptationPolicyVersion}:{}),
    ...(parameters.speechFingerprint!==undefined?{speechFingerprint:parameters.speechFingerprint}:{}),
    ...(parameters.recreationOptions !== undefined ? { optionsKey: recreationOptionsKey(parameters.recreationOptions),
      ...(parameters.brandFingerprint ? { brandFingerprint: parameters.brandFingerprint } : {}) } : {}),
    ...(parameters.transitionMode !== undefined ? { transitionMode: parameters.transitionMode } : {}),
    reference: parameters.referenceAnalysisKey ?? parameters.analysisTaskId,
    ...(parameters.storyboardTaskId ? { storyboardTaskId: parameters.storyboardTaskId,
      storyboardVariantIndex: parameters.storyboardVariantIndex, storyboardConfirmation: parameters.storyboardConfirmation } : {}),
  };
}

export function assertRecreationSnapshot(parameters: Record<string, unknown>): string | undefined {
  if (parameters.generationSnapshot === undefined && parameters.recreationPolicy === undefined) return;
  const expected = recreationSnapshot(parameters);
  const saved = parameters.generationSnapshot as Record<string, unknown> | null | undefined;
  const entries = Object.entries(expected).filter(([, value]) => value !== undefined);
  // JSONB can reorder keys and omit undefined fields.
  if (parameters.recreationPolicy === undefined || !saved || typeof saved !== 'object' || Array.isArray(saved) ||
      !saved.policy || Object.keys(saved).length !== entries.length || entries.some(([key, value]) =>
        key === 'policy' ? !sameRecreationPolicy(saved[key], value, expected.variantCount) : saved[key] !== value)) {
    throw new Error('版本策略或生成依赖快照不一致，请重新确认计划');
  }
  return JSON.stringify(expected);
}
import { assertRecreationOptionBinding, recreationOptionsKey } from './recreation-options.js';

