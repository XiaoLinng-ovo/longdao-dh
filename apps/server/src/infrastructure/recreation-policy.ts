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

export const recreationDirections: Record<RecreationStrategy, { label: string; preserve: string; change: string }> = {
  structure: { label: '结构借鉴', preserve: '开头功能、信息顺序与抽象节奏', change: '重新设计口播与画面，不照搬原片人物、场景或构图' },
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

