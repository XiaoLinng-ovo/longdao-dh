import type { AiGenerateInput } from './types.js';
import { originalPrompt } from '../original-plan.js';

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

function summarizeAnalysisEvidence(evidence: Record<string, unknown> | null) {
  if (!evidence) return null;
  const { asrTranscript: _asr, transcriptProofread, transcript, ...source } = evidence;
  const checked = isRecord(transcript) ? { model: transcript.model, segments: transcript.segments } : transcript;
  return { ...source, transcript: checked, ...(isRecord(transcriptProofread) ? {
    transcriptProofread: { status: transcriptProofread.status, issues: transcriptProofread.issues, warning: transcriptProofread.warning },
  } : {}) };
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
  if (input.parameters.renderMode === 'ai-original' && ['storyboard','product-video','batch-fission'].includes(input.taskType)) return originalPrompt(input.taskType,input.parameters);
  const taskLabel = TASK_LABELS[input.taskType] ?? `AI 生成任务：${input.taskType}`;
  let schema = JSON_SCHEMAS[input.taskType] ?? FALLBACK_SCHEMA;
  const analysis = isRecord(input.parameters.analysis) ? input.parameters.analysis : null;
  const upstreamAnalysis = isRecord(input.parameters.upstreamAnalysis) ? input.parameters.upstreamAnalysis : null;
  const count = typeof input.parameters.count === 'number' ? input.parameters.count : null;
  const frameIndex = typeof input.parameters.frameIndex === 'number' ? input.parameters.frameIndex : null;
  const style = typeof input.parameters.style === 'string' ? input.parameters.style : null;
  const reviewRequirement = typeof input.parameters.reviewRequirement === 'string' ? input.parameters.reviewRequirement : null;
  const evidence = isRecord(input.parameters.analysisEvidence) ? input.parameters.analysisEvidence : null;
  const visual = input.taskType === 'frame-analysis' && evidence?.analysisBasis === 'video-frames' && Array.isArray(input.parameters.visualFrames) && input.parameters.visualFrames.length > 0;
  const nativeVideo=visual&&input.parameters.referenceNativeVideoVersion===1&&isRecord(input.parameters.videoSemanticClip);
  const transcript = evidence?.audioAnalyzed === true || evidence?.transcriptReviewRequired === true ? evidence.transcript : null;
  const sourceEvidence = isRecord(input.parameters.sourceEvidence) ? input.parameters.sourceEvidence : null;
  const remix = input.parameters.renderMode === 'source-remix';

  if (input.taskType === 'frame-analysis') {
    const shape = JSON.parse(schema) as Record<string, unknown>;
    if (transcript || visual) shape.shots = [{ index: 1, sourceStartSeconds: 0, sourceEndSeconds: Math.min(3, Number(evidence?.durationSeconds) || 3),
      sellingPoint: '可观察的商品特征；无法确认的性能须说明不确定', visual: '仅描述实际采样帧，不臆测未观察到的画面', voiceover: '原音轨无相关口播时留空，不使用画面文字替代', subtitle: '字幕建议' }];
    else if (!visual) shape.shots = [];
    if (input.parameters.renderMode === 'ai-original') shape.creativeMethod = { hookPattern: '开头吸引方法', pacing: '节奏与证据局限', demonstration: '演示方式', conversion: '行动引导', reusableTechniques: ['抽象表现方法'], avoidCopying: ['原人物和标志性场景'] };
    shape.logicSteps = visual || transcript ? [{ title: '叙事阶段', timeRange: '有证据的原片时间段', description: '结合转写与采样画面的结构作用、钩子和卖点承接；明确证据局限' }] : [];
    if (visual || transcript) shape.shots = (shape.shots as Record<string, unknown>[]).map(shot => ({ ...shot, logicStage: '叙事阶段', analysis: '该段表达作用、用户心理与卖点承接，区分原口播主张和已核实事实' }));
    if(input.parameters.referenceObservationVersion===1&&visual)shape.shots=(shape.shots as Record<string,unknown>[]).map(shot=>({...shot,
      visualObservations:Object.fromEntries(['camera','action','performance','observedSubtitle'].map(dimension=>[dimension,
        {status:'sample-supported|uncertain|not-observed',description:'具体采样观察与局限；visual仅描述静态画面，动态结论放在此处',evidenceTimestamps:[]}]))}));
    schema = JSON.stringify(shape, null, 2);
  }

  const systemPrompt = [
    '你是中国抖音电商领域的顶级短视频操盘手与内容编导，擅长把商品卖点转化为高转化、可拍摄、可审核的带货内容。',
    '你必须严格遵守：',
    '1. 只输出一个合法 JSON 对象，不要输出 Markdown 代码块、解释或 JSON 之外的任何文字。',
    '2. 所有文案必须使用简体中文，具体、可执行，避免“高端大气”“品质之选”等空泛词。',
    '3. 不得编造商品参数、功效、销量、价格、认证等无法从输入中确认的事实；不确定时只使用输入中的信息。',
    '4. 不得使用医疗功效、绝对化用语、虚假承诺等违反《广告法》与平台审核规则的表达。',
    '5. 口播文案要口语化，按镜头节奏可直接录制；发布文案要包含可用的标签建议。',
    ...(input.taskType === 'frame-analysis' ? [
      '先输出 logicSteps 按原片内容顺序拆解叙事逻辑，每项含 title、timeRange、description；再以 shots 对应各时段的 logicStage、analysis、visual 与口播。不得强行套用黄金钩子、痛点反转等固定结构；只能根据实际转写和采样画面提炼，无音轨时不能推断原口播逻辑。logicSteps 是内容结构分析，不是完整动态分镜已被观察的证明；明确未采样画面、节奏和效果主张的证据局限。纯元数据输入 logicSteps 必须为空数组。',
      '按叙事阶段归纳，logicSteps 最多 8 项，shots 最多 16 项；不要为每条 ASR 短句单独扩写镜头。保留真实时间范围、关键钩子、卖点承接和证据局限，避免重复描述。'
    ] : []),
    ...(input.taskType === 'frame-analysis' && input.parameters.renderMode === 'ai-original' ? [
      ...(evidence?.referenceCoverage ? ['仅提取创作方法。未提供的口播区间不得补写，不得把原片商品的价格、功效、促销、规格或认证带入 creativeMethod。没有可靠口播时，voiceover 必须为空，只描述证据支持的画面结构。'] : []),
      '额外输出 creativeMethod 对象：hookPattern（开头吸引方法）、pacing（节奏与证据局限）、demonstration（演示方式）、conversion（行动引导方法）、reusableTechniques（可借鉴抽象方法字符串数组）、avoidCopying（原人物、场景、标志性构图与台词等不应照搬的元素字符串数组）。仅提炼抽象表现方法，不在该对象逐字引用原口播。不根据4张采样帧臆测未观察到的动态或整片镜头切换。',
    ] : []),
    ...(input.taskType === 'frame-analysis' && visual ? [
      ...(input.parameters.referenceObservationVersion===1?['当前窗口最多16个叙事片段，每个shots必须提供visualObservations，分别给camera/action/performance/observedSubtitle的status、description、evidenceTimestamps。status只允许sample-supported、uncertain、not-observed。采样支持的camera/action必须引用本片段内至少两张内容不同的实际图片，其他sample-supported项至少一张；只能引用实际提供的原片时间，不得填窗口边界充数。无法判断用uncertain，采样未见用not-observed，均须说明局限；不得把未见等同不存在。动作和运镜始终只是采样变化推断，不能宣称连续运动已验证。visual只写静态观察，动态结论放入visualObservations。']:[]),
      nativeVideo?'6. 输入包含原片窗口无声视频代理及按绝对时间解码的锚点图。结合代理观察主体动作、完成状态、相机与主体运动区别、运镜方向、表演和叙事推进；代理8fps，请求供应商2fps，不保证逐帧或快速动作全被观察，细节不清须明确不确定。'
        :'6. 输入包含从原视频按时间顺序解码的关键帧图片。仅根据这些真实图片描述 scene、person、product、mood；不能从画面确认的信息请写明无法确认。',
      nativeVideo?'7. 将代理中的观察、锚点帧证据与创作建议区分。视频内0秒对应窗口起点，输出统一原片绝对秒数；visualObservations仍严格遵守锚点引用要求，不虚构额外图片，不把视频推断当成逐帧验证。'
        :'7. 将画面观察与 hook、audience、direction、reason 等创作建议区分；shots 仅描述已采样画面，不得编造未看到的镜头或完整镜头节奏。',
      transcript ? '8. 提供了带时间戳的语音转写草稿，仅来自原视频音轨的语音识别，尚待人工核查。不要使用字幕或画面文字替代口播。结合采样画面匹配镜头和卖点，不得将画面文字当作口播或擅自改写参考文字。原口播主张不是已核实商品事实；不要声称分析过背景音乐、语气或完整运动。shots 每项必须含 sourceStartSeconds、sourceEndSeconds、sellingPoint、voiceover 和 visual，时间必须落在原视频范围，未采样画面须写明未确认。'
        : '8. 未提供音频或语音转写，不得声称听到了原口播或背景音乐。voiceover 留空。参考分析仅用于学习钩子、需求、展示、节奏和转化思路，不是复刻原片；sourceStartSeconds/sourceEndSeconds 只标注可确认的采样范围，不能确认时可以省略，不得编造时间。sellingPoint 可以为空，不要求每个展示镜头都有卖点。',
    ] : input.taskType === 'frame-analysis' ? [
      '6. 当前输入仅包含素材元数据，没有原视频、关键帧图片或原口播。不得声称看过视频或识别了画面。',
      '7. scene、person、product、mood 必须返回空字符串，shots 必须返回空数组；hook、audience、direction、reason 仅给出基于标题和商品信息的创作建议，不得把建议描述为原视频事实。',
    ] : []),
    ...(remix ? [
      '这是原素材混剪，不是重新拍摄或凭空生成画面。只能选取 sourceEvidence 中原视频时长范围内的片段。',
      input.parameters.durationSeconds === 5
        ? '成片仅 5 秒：shots 包含 1 至 3 个镜头，所有 voiceover 合计不超过 20 个汉字，正常语速可在 5 秒内说完。每项必须含 sourceStartSeconds、sourceEndSeconds（秒数数值）、sellingPoint、voiceover 和 visual。只突出一个真实卖点，不使用长口播。'
        : '为每个成片输出 shots 数组，包含 2 至 8 个镜头；每项必须含 sourceStartSeconds、sourceEndSeconds（秒数数值）、sellingPoint（对应卖点）、voiceover（该段新的配音文本，15至50字）和 visual（画面依据与不确定性）。',
      '每段选取至少 1 秒且不超过 15 秒。避免原人物对口型镜头；未采样的画面不得描述为已确认。新口播只使用已核实商品信息，禁止把原口播中的效果、价格或承诺直接当事实。',
      'spokenScript 必须为 shots 中 voiceover 的合并；各版须改变开头、镜头次序或表达角度，不得只替换标题。不要输出没有 shots 的变体。',
    ] : []),
  ].join('\n');

  const context = {
    taskType: input.taskType,
    taskLabel,
    promptVersion: input.promptVersion ?? null,
    product: summarizeProductContext(input.product),
    sourceVideo: summarizeVideoContext(input.video ?? (isRecord(input.parameters.sourceVideo) ? input.parameters.sourceVideo : null)),
    frameIndex,
    ...(input.taskType === 'frame-analysis' ? { analysisBasis: visual ? 'video-frames' : 'metadata-only', visualInputAvailable: visual, analysisEvidence: summarizeAnalysisEvidence(evidence) } : {}),
    analysis,
    upstreamAnalysis,
    ...(sourceEvidence ? { sourceEvidence } : {}),
    ...(remix && isRecord(input.parameters.confirmedStoryboard) ? { confirmedStoryboard: input.parameters.confirmedStoryboard } : {}),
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
    ...(transcript || remix ? ['额外结构要求：每个 shots 项须提供 {"sourceStartSeconds":0,"sourceEndSeconds":3,"sellingPoint":"可验证卖点或不确定性","voiceover":"该段口播","visual":"有依据的画面描述"}。批量任务的 shots 位于每个 variants 项中。'] : []),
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
    ...(parameters.renderMode === 'ai-original' ? { creativeInstructions: { system: customSystemPrompt ?? '', user: customUserPrompt ?? '' } } : {}),
    systemPrompt: customSystemPrompt ? `${prompt.systemPrompt}\n\n额外要求：\n${customSystemPrompt}` : prompt.systemPrompt,
    userPrompt: customUserPrompt ? `${prompt.userPrompt}\n\n额外要求：\n${customUserPrompt}` : prompt.userPrompt,
    expectJson: parameters.expectJson ?? prompt.expectJson,
  };
}

export type { AiGenerateInput };
