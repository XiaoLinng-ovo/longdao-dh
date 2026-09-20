import type { AiGenerateInput } from './types.js';

export type GenerationPromptInput = {
  taskType: string;
  product?: Record<string, unknown> | null;
  video?: Record<string, unknown> | null;
  parameters: Record<string, unknown>;
  promptVersion?: string | null;
};

export type GenerationPrompt = {
  systemPrompt: string;
  userPrompt: string;
  expectJson: boolean;
};

const TASK_LABELS: Record<string, string> = {
  'frame-analysis': '单帧画面分析',
  storyboard: '短视频分镜脚本',
  'product-video': '商品专属短视频脚本与口播',
  'batch-fission': '批量内容裂变文案',
};

const JSON_SCHEMAS: Record<string, string> = {
  'frame-analysis': `{
  "scene": "画面场景描述",
  "person": "出镜人物与状态",
  "product": "商品出现方式与卖点呈现",
  "mood": "画面情绪与风格",
  "hook": "前3秒钩子文案",
  "audience": "目标人群",
  "direction": "内容方向",
  "reason": "该方向的转化理由",
  "shots": [
    { "index": 1, "timeRange": "0-3s", "visual": "画面内容", "subtitle": "字幕", "voiceover": "口播" }
  ]
}`,
  storyboard: `{
  "title": "视频标题",
  "durationSeconds": 30,
  "shots": [
    { "index": 1, "timeRange": "0-3s", "visual": "画面内容", "subtitle": "字幕", "voiceover": "口播", "camera": "镜头运动", "transition": "转场方式" }
  ],
  "musicSuggestion": "背景音乐建议",
  "publishCopy": "发布文案"
}`,
  'product-video': `{
  "title": "视频标题",
  "durationSeconds": 30,
  "scriptHooks": ["可用钩子1", "可用钩子2", "可用钩子3"],
  "spokenScript": "完整口播脚本",
  "publishCopy": "发布文案与话题标签建议",
  "shots": [
    { "index": 1, "timeRange": "0-3s", "visual": "画面内容", "subtitle": "字幕", "voiceover": "口播" }
  ]
}`,
  'batch-fission': `{
  "variants": [
    {
      "title": "变体标题",
      "scriptHooks": ["钩子1", "钩子2", "钩子3"],
      "spokenScript": "该变体的完整口播脚本",
      "publishCopy": "该变体的发布文案",
      "copyrightHint": "素材与音乐使用提示"
    }
  ],
  "copyrightHint": "整体版权合规提示"
}`,
};

const FALLBACK_SCHEMA = `{ "result": "结构化结果", "summary": "结果摘要" }`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compact(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 只保留对生成真正有用的业务字段，避免把整行数据库记录塞给模型。 */
export function summarizeProductContext(product?: Record<string, unknown> | null) {
  if (!product) return null;
  const metrics = isRecord(product.metrics) ? product.metrics : {};
  return {
    id: product.id ?? null,
    title: product.title ?? null,
    categoryPath: Array.isArray(product.categoryPath) ? product.categoryPath : [],
    price: metrics.price ?? product.price ?? null,
    gmv: metrics.gmv ?? product.gmv ?? null,
    sales: metrics.sales ?? product.sales ?? null,
    commissionRate: metrics.commissionRate ?? product.commissionRate ?? null,
    conversionRate: metrics.conversionRate ?? product.conversionRate ?? null,
    roi: metrics.roi ?? product.roi ?? null,
    score: metrics.score ?? product.score ?? null,
    growth: metrics.growth ?? product.growth ?? null,
    tags: Array.isArray(product.tags) ? product.tags : [],
  };
}

export function summarizeVideoContext(video?: Record<string, unknown> | null) {
  if (!video) return null;
  return {
    id: video.id ?? null,
    title: video.title ?? null,
    creatorName: video.creatorName ?? null,
    platform: video.platform ?? null,
    views: video.views ?? null,
    conversionRate: video.conversionRate ?? null,
    durationSeconds: video.durationSeconds ?? null,
    reviewStatus: video.reviewStatus ?? null,
    tags: Array.isArray(video.tags) ? video.tags : [],
  };
}

/**
 * 为四类核心 AI 任务构建可直接交给 OpenAI 兼容模型的提示词。
 * 该函数不访问数据库，保证可独立做契约测试。
 */
export function buildGenerationPrompt(input: GenerationPromptInput): GenerationPrompt {
  const taskLabel = TASK_LABELS[input.taskType] ?? `AI 生成任务：${input.taskType}`;
  const schema = JSON_SCHEMAS[input.taskType] ?? FALLBACK_SCHEMA;
  const analysis = isRecord(input.parameters.analysis) ? input.parameters.analysis : null;
  const upstreamAnalysis = isRecord(input.parameters.upstreamAnalysis) ? input.parameters.upstreamAnalysis : null;
  const count = typeof input.parameters.count === 'number' ? input.parameters.count : null;
  const frameIndex = typeof input.parameters.frameIndex === 'number' ? input.parameters.frameIndex : null;
  const style = typeof input.parameters.style === 'string' ? input.parameters.style : null;
  const reviewRequirement = typeof input.parameters.reviewRequirement === 'string' ? input.parameters.reviewRequirement : null;

  const systemPrompt = [
    '你是中国抖音电商领域的顶级短视频操盘手与内容编导，擅长把商品卖点转化为高转化、可拍摄、可审核的带货内容。',
    '你必须严格遵守：',
    '1. 只输出一个合法 JSON 对象，不要输出 Markdown 代码块、解释或 JSON 之外的任何文字。',
    '2. 所有文案必须使用简体中文，具体、可执行，避免“高端大气”“品质之选”等空泛词。',
    '3. 不得编造商品参数、功效、销量、价格、认证等无法从输入中确认的事实；不确定时只使用输入中的信息。',
    '4. 不得使用医疗功效、绝对化用语、虚假承诺等违反《广告法》与平台审核规则的表达。',
    '5. 口播文案要口语化，按镜头节奏可直接录制；发布文案要包含可用的标签建议。',
  ].join('\n');

  const context = {
    taskType: input.taskType,
    taskLabel,
    promptVersion: input.promptVersion ?? null,
    product: summarizeProductContext(input.product),
    sourceVideo: summarizeVideoContext(input.video),
    frameIndex,
    analysis,
    upstreamAnalysis,
    style,
    reviewRequirement,
    requestedVariantCount: count,
  };

  const userPrompt = [
    '请基于以下真实业务上下文生成结果：',
    compact(context),
    '',
    '必须严格输出的 JSON 结构如下：',
    schema,
    input.taskType === 'batch-fission'
      ? `请输出 ${count ?? '指定数量'} 个明显不同的变体，每个变体使用不同的钩子角度与表达方式。`
      : '只输出一个完整结果对象。',
  ].join('\n');

  return { systemPrompt, userPrompt, expectJson: true };
}

export function buildPromptParameters(
  input: GenerationPromptInput,
  parameters: Record<string, unknown>,
): Record<string, unknown> {
  const prompt = buildGenerationPrompt(input);
  const customSystemPrompt = typeof parameters.systemPrompt === 'string' && parameters.systemPrompt.trim()
    ? parameters.systemPrompt.trim()
    : null;
  const customUserPrompt = typeof parameters.userPrompt === 'string' && parameters.userPrompt.trim()
    ? parameters.userPrompt.trim()
    : null;

  return {
    ...parameters,
    systemPrompt: customSystemPrompt ?? prompt.systemPrompt,
    userPrompt: customUserPrompt ? `${prompt.userPrompt}\n\n额外要求：\n${customUserPrompt}` : prompt.userPrompt,
    expectJson: parameters.expectJson ?? prompt.expectJson,
  };
}

export type { AiGenerateInput };
