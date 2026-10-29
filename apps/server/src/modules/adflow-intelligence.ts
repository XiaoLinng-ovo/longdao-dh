import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { getSessionUser } from '../infrastructure/session.js';
import { ok, fail } from '../types.js';

type IntelligenceQuery = { productId?: string; videoId?: string; budget?: string };

type ProductContext = {
  title: string;
  categoryPath: string[];
  metadata: Record<string, unknown>;
  metrics: Record<string, unknown>;
};

type VideoContext = {
  title: string;
  views: number;
  conversionRate: number;
  durationSeconds: number;
  platform: string | null;
  metadata: Record<string, unknown>;
};

type AudienceInsight = {
  primaryAudience: string;
  genderRatio: number;
  coreInterests: string[];
  activeHours: string[];
  basis: string[];
};

type BudgetAllocation = {
  label: string;
  percentage: number;
  amount: number;
  color: string;
  reason: string;
};

type AdflowIntelligence = {
  generatedAt: string;
  productTitle: string;
  videoTitle: string | null;
  suggestedDailyBudget: number;
  suggestedTargetRoi: number;
  audience: AudienceInsight;
  allocation: BudgetAllocation[];
  rationale: string[];
};

function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function productNumber(metadata: Record<string, unknown>, metrics: Record<string, unknown>, key: string): number {
  if (isRecord(metrics) && metrics[key] !== undefined) return asNumber(metrics[key]);
  if (isRecord(metadata) && metadata[key] !== undefined) return asNumber(metadata[key]);
  return 0;
}

function categoryText(paths: string[] | unknown): string {
  if (!Array.isArray(paths)) return '';
  return paths.map((item) => String(item)).join(' ').toLowerCase();
}

const DOMAIN_INTERESTS: Array<{ pattern: RegExp; interests: string[]; femaleBase: number }> = [
  { pattern: /美妆|护肤|彩妆|口红|腮红|精华|面膜/, interests: ['美妆护肤', '国货品牌', '妆教教程'], femaleBase: 72 },
  { pattern: /防晒|雨伞|伞/, interests: ['防晒出行', '户外场景', '实用测评'], femaleBase: 62 },
  { pattern: /咖啡|饮品|食品|牛奶/, interests: ['生活方式', '办公场景', '口感测评'], femaleBase: 58 },
  { pattern: /洗地机|家电|清洁|数码|3c/, interests: ['品质生活', '家庭清洁', '硬核测评'], femaleBase: 56 },
  { pattern: /服饰|穿搭|鞋|包/, interests: ['穿搭灵感', '通勤造型', '种草推荐'], femaleBase: 68 },
];

function domainFor(category: string, title: string): { interests: string[]; femaleBase: number } {
  const text = `${category} ${title}`.toLowerCase();
  for (const item of DOMAIN_INTERESTS) {
    if (item.pattern.test(text)) return { interests: [...item.interests], femaleBase: item.femaleBase };
  }
  return { interests: ['生活方式', '实用好物', '种草推荐'], femaleBase: 58 };
}

function activeHoursFor(durationSeconds: number): string[] {
  if (durationSeconds > 60) return ['12:00-14:00', '19:00-22:00'];
  if (durationSeconds > 30) return ['12:00-14:00', '20:00-23:00'];
  return ['07:00-09:00', '12:00-14:00', '20:00-23:00'];
}

function reasonFor(video: VideoContext | null, product: ProductContext): string[] {
  const category = categoryText(product.categoryPath);
  const basis: string[] = [];
  if (video) basis.push(`源视频转化率 ${video.conversionRate.toFixed(1)}%`);
  if (video && video.views > 0) basis.push(`源视频播放 ${Math.round(video.views).toLocaleString('zh-CN')}`);
  if (category) basis.push(`商品类目 ${category}`);
  return basis.length ? basis : ['已选商品与可用素材'];
}

const ALLOCATION_COLORS = ['#fe2c55', '#ff8a00', '#2563eb', '#00b853'];

function buildAllocation(budget: number, video: VideoContext | null): BudgetAllocation[] {
  const conversionRate = video?.conversionRate ?? 0;
  const strongComparison = clamp(Math.round(36 + (conversionRate - 2.5) * 2.5), 26, 46);
  const review = clamp(Math.round(26 + (conversionRate - 2) * 1.5), 22, 32);
  const scene = clamp(Math.round(20 - (conversionRate - 2.5) * 1.2), 14, 24);
  const remaining = 100 - strongComparison - review - scene;
  const labels = ['测评对比', '种草推荐', '场景种草', '达人混剪'];
  const weights = [strongComparison, review, scene, remaining];
  const reasons = [
    '突出真实使用前后对比，建立信任',
    '以口播种草强化卖点记忆',
    '还原使用场景，降低决策门槛',
    '借助达人素材做二次混剪分发',
  ];
  return weights.map((weight, index) => ({
    label: labels[index],
    percentage: weight,
    amount: Math.round(budget * weight / 100),
    color: ALLOCATION_COLORS[index],
    reason: reasons[index],
  }));
}

import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';

function extractJsonText(text: unknown): string {
  if (typeof text !== 'string') return '';
  const withoutFence = text.replace(/```(?:json)?/gi, '');
  const first = withoutFence.indexOf('{');
  const last = withoutFence.lastIndexOf('}');
  return first >= 0 && last > first ? withoutFence.slice(first, last + 1) : '';
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean).slice(0, 6);
  return [];
}

type AiIntelligenceSuggestion = {
  suggestedDailyBudget?: number;
  suggestedTargetRoi?: number;
  audience?: {
    primaryAudience?: string;
    genderRatio?: number;
    coreInterests?: string[];
    activeHours?: string[];
  };
  allocation?: BudgetAllocation[];
  rationale?: string[];
};

export function normalizeAiIntelligence(value: Record<string, unknown>): AiIntelligenceSuggestion {
  const audience = isRecord(value.audience) ? value.audience : {};
  const rawBudget = asNumber(value.suggestedDailyBudget ?? value.dailyBudget);
  const rawRoi = asNumber(value.suggestedTargetRoi ?? value.targetRoi);
  const genderValue = audience.genderRatio ?? audience.femaleRatio;
  const rawGenderRatio = genderValue === undefined || genderValue === null || genderValue === '' ? NaN : Number(genderValue);
  return {
    suggestedDailyBudget: rawBudget > 0 ? Math.round(rawBudget) : undefined,
    suggestedTargetRoi: rawRoi > 0 ? Number(rawRoi.toFixed(2)) : undefined,
    audience: {
      ...(typeof audience.primaryAudience === 'string' && audience.primaryAudience.trim() ? { primaryAudience: audience.primaryAudience.trim() } : {}),
      ...(Number.isFinite(rawGenderRatio) ? { genderRatio: clamp(rawGenderRatio, 0, 100) } : {}),
      coreInterests: asStringArray(audience.coreInterests),
      activeHours: asStringArray(audience.activeHours),
    },
    allocation: Array.isArray(value.allocation)
      ? value.allocation
        .filter(isRecord)
        .slice(0, 4)
        .map((item, index) => ({
          label: asString(item.label) || ['测评对比', '种草推荐', '场景种草', '达人混剪'][index],
          percentage: clamp(asNumber(item.percentage), 0, 100),
          amount: Math.round(asNumber(item.amount ?? item.budget)),
          color: ALLOCATION_COLORS[index % ALLOCATION_COLORS.length],
          reason: asString(item.reason) || '基于模型建议配置',
        }))
      : undefined,
    rationale: asStringArray(value.rationale ?? value.reasons),
  };
}

async function generateAiIntelligence(params: {
  workspaceId: string;
  product: ProductContext;
  video: VideoContext | null;
  historyRoi: number;
  campaignCount: number;
  suggestedDailyBudget: number;
  suggestedTargetRoi: number;
}): Promise<AiIntelligenceSuggestion | null> {
  const configured = await getConfiguredAiProvider(params.workspaceId);
  if (!configured) return null;

  try {
    const result = await configured.provider.generate({
      workspaceId: params.workspaceId,
      taskId: `adflow-intelligence-${Date.now()}`,
      taskType: 'adflow-intelligence',
      provider: configured.provider.name,
      model: configured.model,
      inputReferences: {
        product: params.product,
        video: params.video,
        historyRoi: params.historyRoi,
        campaignCount: params.campaignCount,
        suggestedDailyBudget: params.suggestedDailyBudget,
        suggestedTargetRoi: params.suggestedTargetRoi,
      },
      parameters: {
        systemPrompt: '你是直播电商智能投流顾问。请严格输出 JSON，不要输出 Markdown。字段包括 suggestedDailyBudget、suggestedTargetRoi、audience、allocation、rationale。',
        userPrompt: JSON.stringify({
          商品: params.product,
          可用素材: params.video,
          历史ROI: params.historyRoi,
          历史计划数: params.campaignCount,
          默认日预算: params.suggestedDailyBudget,
          默认目标ROI: params.suggestedTargetRoi,
        }),
      },
    });

    if (result.status !== 'succeeded') return null;
    const text = result.outputReferences?.text ?? result.outputReferences?.content;
    const jsonText = extractJsonText(text);
    if (!jsonText) return null;
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!isRecord(parsed)) return null;
    return normalizeAiIntelligence(parsed);
  } catch (error) {
    console.warn('[adflow-intelligence] AI model suggestion failed, fallback to rule-based', error);
    return null;
  }
}

export async function registerAdflowIntelligenceRoutes(app: FastifyInstance) {
  app.get<{ Querystring: IntelligenceQuery }>('/api/v1/adflow/intelligence', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');

    const { productId, videoId, budget } = request.query ?? {};
    if (!productId) return fail(request, reply, 400, 'PRODUCT_REQUIRED', 'productId is required');

    const productResult = await query<{ title: string; categoryPath: string[]; metadata: Record<string, unknown>; metrics: Record<string, unknown> | null }>(
      `SELECT p.title, p.category_path AS "categoryPath", p.metadata,
              coalesce(pm.metrics, '{}'::jsonb) AS metrics
         FROM products p
         LEFT JOIN LATERAL (
           SELECT metrics
             FROM product_metrics pm
            WHERE pm.product_id = p.id
              AND pm.workspace_id = p.workspace_id
            ORDER BY pm.period_end DESC
            LIMIT 1
         ) pm ON true
        WHERE p.workspace_id = $1 AND p.id = $2 AND p.status = 'active'`,
      [user.workspaceId, productId],
    );

    const productRow = productResult?.rows[0];
    if (!productRow) return fail(request, reply, 404, 'PRODUCT_NOT_FOUND', 'Product is not available in the current workspace');

    const product: ProductContext = {
      title: productRow.title,
      categoryPath: Array.isArray(productRow.categoryPath) ? productRow.categoryPath : [],
      metadata: isRecord(productRow.metadata) ? productRow.metadata : {},
      metrics: isRecord(productRow.metrics) ? productRow.metrics : {},
    };

    let video: VideoContext | null = null;
    if (videoId) {
      const videoResult = await query<{ title: string; views: string | number; conversionRate: string | number; durationSeconds: string | number; platform: string | null; metadata: unknown }>(
        `SELECT title, views, conversion_rate::float AS "conversionRate", duration_seconds AS "durationSeconds",
                source_platform AS platform, metadata
           FROM video_materials
          WHERE workspace_id = $1 AND id = $2 AND product_id = $3`,
        [user.workspaceId, videoId, productId],
      );
      const videoRow = videoResult?.rows[0];
      if (!videoRow) {
        return fail(request, reply, 404, 'VIDEO_NOT_FOUND', 'Video is not available for the selected product');
      }
      video = {
        title: videoRow.title,
        views: asNumber(videoRow.views),
        conversionRate: asNumber(videoRow.conversionRate),
        durationSeconds: asNumber(videoRow.durationSeconds),
        platform: videoRow.platform,
        metadata: isRecord(videoRow.metadata) ? videoRow.metadata : {},
      };
    }

    const historyResult = await query<{ avgRoi: string | number; campaignCount: string | number }>(
      `SELECT coalesce(avg(CASE WHEN spend > 0 THEN gmv / spend ELSE null END), 0)::float AS "avgRoi",
              count(*)::int AS "campaignCount"
         FROM campaigns
        WHERE workspace_id = $1
          AND product_id = $2
          AND ($3::uuid IS NULL OR video_id = $3)`,
      [user.workspaceId, productId, videoId ?? null],
    );
    const historyRoi = asNumber(historyResult?.rows[0]?.avgRoi);
    const campaignCount = Math.round(asNumber(historyResult?.rows[0]?.campaignCount));

    const category = categoryText(product.categoryPath);
    const domain = domainFor(category, product.title);
    const videoConversion = video?.conversionRate ?? productNumber(product.metadata, product.metrics, 'conversionRate');
    const growth = productNumber(product.metadata, product.metrics, 'growth');
    const gmv = productNumber(product.metadata, product.metrics, 'gmv');
    const dailyBudget = asNumber(budget) > 0
      ? asNumber(budget)
      : clamp(Math.max(200, Math.round(gmv / 45)), 200, 200000);
    const targetRoi = historyRoi > 0
      ? clamp(Number(historyRoi.toFixed(2)), 1.5, 5)
      : clamp(Number((2.3 + videoConversion * 0.12).toFixed(2)), 1.5, 4.5);

    const femaleRatio = clamp(domain.femaleBase + Math.round(videoConversion * 2.2) + Math.min(4, Math.round(growth / 8)), 42, 92);
    const interests = domain.interests.slice(0, 3);
    if (growth >= 30) interests.push('高增长爆品');

    const allocation = buildAllocation(dailyBudget, video);

    const ruleIntelligence: AdflowIntelligence = {
      generatedAt: new Date().toISOString(),
      productTitle: product.title,
      videoTitle: video?.title ?? null,
      suggestedDailyBudget: dailyBudget,
      suggestedTargetRoi: targetRoi,
      audience: {
        primaryAudience: `25-35岁 · ${Math.round(femaleRatio)}% 女性`,
        genderRatio: femaleRatio,
        coreInterests: interests,
        activeHours: activeHoursFor(video?.durationSeconds ?? 0),
        basis: reasonFor(video, product),
      },
      allocation,
      rationale: [
        campaignCount > 0
          ? `已参考 ${campaignCount} 条同品计划的历史 ROI ${historyRoi.toFixed(2)}`
          : '暂无同品历史计划，采用类目基准与素材表现推算',
        `商品转化率 ${videoConversion.toFixed(1)}%，增长率 ${growth.toFixed(1)}%`,
        '预算按素材转化能力拆分为测评、种草、场景与达人混剪四类',
      ],
    };

    const aiSuggestion = await generateAiIntelligence({
      workspaceId: user.workspaceId,
      product,
      video,
      historyRoi,
      campaignCount,
      suggestedDailyBudget: dailyBudget,
      suggestedTargetRoi: targetRoi,
    });

    const intelligence: AdflowIntelligence = aiSuggestion
      ? {
          ...ruleIntelligence,
          suggestedDailyBudget: aiSuggestion.suggestedDailyBudget ?? ruleIntelligence.suggestedDailyBudget,
          suggestedTargetRoi: aiSuggestion.suggestedTargetRoi ?? ruleIntelligence.suggestedTargetRoi,
          audience: {
            ...ruleIntelligence.audience,
            ...aiSuggestion.audience,
            coreInterests: aiSuggestion.audience?.coreInterests?.length
              ? aiSuggestion.audience.coreInterests
              : ruleIntelligence.audience.coreInterests,
            activeHours: aiSuggestion.audience?.activeHours?.length
              ? aiSuggestion.audience.activeHours
              : ruleIntelligence.audience.activeHours,
          },
          allocation: aiSuggestion.allocation?.length ? aiSuggestion.allocation : ruleIntelligence.allocation,
          rationale: aiSuggestion.rationale?.length ? aiSuggestion.rationale : ruleIntelligence.rationale,
        }
      : ruleIntelligence;

    return ok(request, intelligence);
  });
}
