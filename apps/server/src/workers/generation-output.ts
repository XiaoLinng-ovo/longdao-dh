/**
 * 生成 Worker 的纯逻辑层：与数据库、BullMQ 解耦，便于契约测试。
 * 负责把 OpenAI 兼容模型的返回结果规范化为可落库内容，缺失时回退规则模板。
 */

export type ProviderResultShape = {
  outputReferences?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  rawResponse?: unknown;
};

export type FissionVariant = {
  title?: string;
  scriptHooks: string[];
  spokenScript: string;
  publishCopy: string;
  copyrightHint: string;
};

export type ProductVideoContent = {
  title: string;
  durationSeconds: number | null;
  scriptHooks: string[];
  spokenScript: string;
  publishCopy: string;
  shots: unknown[];
};

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isRecordLike(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

export function normalizeParameters(parameters: unknown): Record<string, unknown> {
  if (isRecordLike(parameters)) return parameters;
  if (typeof parameters === 'string') {
    try {
      const parsed = JSON.parse(parameters) as unknown;
      if (isRecordLike(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

export function extractAiText(providerResult: ProviderResultShape): string {
  const refs = providerResult.outputReferences ?? {};
  const value = refs.text ?? refs.content;
  if (typeof value === 'string') return value.trim();
  if (isRecordLike(value)) {
    const nested = value.text ?? value.content;
    if (typeof nested === 'string') return nested.trim();
  }
  return '';
}

/**
 * 优先提取模型返回的结构化对象。
 * OpenAI 兼容 Provider 会同时把解析结果放在 outputReferences.structured 与顶层字段，
 * 因此这里两种形态都要兼容。
 */
export function extractStructuredOutput(providerResult: ProviderResultShape): Record<string, unknown> | null {
  const refs = providerResult.outputReferences;
  if (!isRecordLike(refs)) return null;
  const structured = refs.structured;
  if (isRecordLike(structured)) return structured;
  const flat = Object.fromEntries(
    Object.entries(refs).filter(([key]) => key !== 'text' && key !== 'content' && key !== 'structured'),
  );
  return Object.keys(flat).length > 0 ? flat : null;
}

/**
 * 规则回退时的裂变角度池。
 * 没有配置真实大模型时，也要保证同一次裂变任务产出的多条素材在钩子、口播、
 * 发布文案和画面上真正不同，而不是同一份内容的重复副本。
 */
const FISSION_ANGLES = [
  { label: '痛点开场', lead: '还在踩坑？先看这条再说', cta: '先看实测再决定' },
  { label: '实测对比', lead: '真实对比给你看，差距一目了然', cta: '对比之后更好选' },
  { label: '清单速看', lead: '三个关键点一次讲清', cta: '照着这份清单选' },
  { label: '场景代入', lead: '上班出门的真实使用场景', cta: '看看真实场景表现' },
  { label: '口碑拆解', lead: '同类人群都在关注的点', cta: '参考真实反馈再下单' },
  { label: '性价比算账', lead: '同样的预算到底怎么选', cta: '算完这笔账再决定' },
] as const;

export function diversifyFissionVariant(base: FissionVariant, index: number): FissionVariant {
  const angle = FISSION_ANGLES[index % FISSION_ANGLES.length];
  const cycle = Math.floor(index / FISSION_ANGLES.length);
  const label = cycle > 0 ? `${angle.label}${cycle + 1}` : angle.label;
  return {
    title: `${angle.lead}`,
    scriptHooks: [angle.lead, ...base.scriptHooks.filter((item) => item !== angle.lead).slice(0, 2)],
    spokenScript: `【${label}】${base.spokenScript} 结尾引导：${angle.cta}。`,
    publishCopy: `${label}｜${base.publishCopy}`,
    copyrightHint: base.copyrightHint,
  };
}

function fissionContentFromParameters(parameters: Record<string, unknown>): FissionVariant {
  const analysis = isRecordLike(parameters.analysis) ? parameters.analysis : {};
  const pick = (value: unknown, fallback: string) => optionalString(value) ?? fallback;
  const hook = pick(analysis.hook, '真实场景开箱，突出使用前后对比');
  const direction = pick(analysis.direction, '测评对比');
  const reason = pick(analysis.reason, '真实可信，利于转化');
  return {
    scriptHooks: [
      hook,
      '同类人群都在关注',
      '重点看真实效果',
    ],
    spokenScript: '开头直接点出核心卖点，中段展示真实使用过程，结尾引导点击商品查看。',
    publishCopy: `${direction}方向，核心卖点：${reason}。适合做口播+字幕混剪。`,
    copyrightHint: '基于已授权素材生成，建议发布前复核音乐与口播授权',
  };
}

/**
 * 把模型返回的 variants 规范化为可落库结构；不足部分用规则模板补齐，
 * 保证即使模型返回部分字段也能产出完整的裂变素材。
 */
export function fissionVariantsFromOutput(
  structured: Record<string, unknown> | null,
  parameters: Record<string, unknown>,
  count: number,
): FissionVariant[] {
  const fallback = fissionContentFromParameters(parameters);
  const variants: FissionVariant[] = [];
  const rawVariants = structured && Array.isArray(structured.variants) ? structured.variants : [];
  const overallCopyrightHint = structured ? optionalString(structured.copyrightHint) : undefined;

  for (const raw of rawVariants) {
    if (!isRecordLike(raw)) continue;
    const scriptHooks = normalizeStringArray(raw.scriptHooks);
    variants.push({
      title: optionalString(raw.title),
      scriptHooks: scriptHooks.length > 0 ? scriptHooks : fallback.scriptHooks,
      spokenScript: optionalString(raw.spokenScript) ?? fallback.spokenScript,
      publishCopy: optionalString(raw.publishCopy) ?? fallback.publishCopy,
      copyrightHint: optionalString(raw.copyrightHint) ?? overallCopyrightHint ?? fallback.copyrightHint,
    });
  }

  while (variants.length < count) {
    variants.push(diversifyFissionVariant(fallback, variants.length));
  }
  return variants.slice(0, Math.max(count, 1));
}

/** 商品视频优先使用模型给出的标题/脚本/口播/分镜，缺失字段回退到规则模板。 */
export function productVideoContentFromOutput(
  structured: Record<string, unknown> | null,
  parameters: Record<string, unknown>,
): ProductVideoContent {
  const fallback = fissionContentFromParameters(parameters);
  const fallbackTitle = optionalString(parameters.title) ?? '商品专属演示视频';
  const structuredRecord = structured ?? {};
  const duration = structuredRecord.durationSeconds;
  const hooks = normalizeStringArray(structuredRecord.scriptHooks);
  return {
    title: optionalString(structuredRecord.title) ?? fallbackTitle,
    durationSeconds: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
    scriptHooks: hooks.length > 0 ? hooks : fallback.scriptHooks,
    spokenScript: optionalString(structuredRecord.spokenScript) ?? fallback.spokenScript,
    publishCopy: optionalString(structuredRecord.publishCopy) ?? fallback.publishCopy,
    shots: Array.isArray(structuredRecord.shots) ? structuredRecord.shots : [],
  };
}
