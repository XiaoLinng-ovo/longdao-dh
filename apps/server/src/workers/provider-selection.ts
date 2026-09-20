export type ProviderSelection = {
  provider: string;
  model: string;
  configured: boolean;
};

/**
 * 选择本次生成实际使用的 Provider。
 * 规则：工作区真实模型配置优先；未配置时不允许回退 mock，返回 configured=false 由调用方明确失败。
 */
export function selectGenerationProvider(input: {
  configured: { name: string; model: string } | null;
  explicitProvider?: string | null;
  explicitModel?: string | null;
}): ProviderSelection {
  if (input.configured) {
    return { provider: input.configured.name, model: input.configured.model, configured: true };
  }
  const explicit = input.explicitProvider?.trim();
  if (explicit && !explicit.startsWith('mock-')) {
    return { provider: explicit, model: input.explicitModel?.trim() || 'default', configured: true };
  }
  return { provider: 'openai-compatible', model: 'unconfigured', configured: false };
}
