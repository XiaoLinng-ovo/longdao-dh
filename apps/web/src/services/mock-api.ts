import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  CampaignSummary,
  DashboardSnapshot,
  FissionAsset,
  FissionInput,
  FinanceReport,
  GenerationTask,
  GenerationTaskListInput,
  PlatformAsset,
  PlatformConnection,
  PlatformConnectionCreateInput,
  PlatformConnectionListInput,
  PlatformConnectionSyncMaterialsResult,
  PlatformConnectionSyncStatus,
  CampaignPerformanceReport,
  AnalyticsView,
  AnalyticsViewCreateInput,
  AnalyticsViewListInput,
  AnalyticsViewUpdateInput,
  OrderRefundInput,
  PromptKind,
  PromptStatus,
  PromptTemplate,
  PromptVersion,
  PromptTemplateListInput,
  PromptTemplateCreateInput,
  PromptTemplateUpdateInput,
  PromptVersionCreateInput,
  AiCostReport,
  ReviewSummary,
  Product,
  ProductFilters,
  VideoFilters,
  VideoMaterial,
} from '../features/workspace/types';
import { top20Products } from '../features/products/product-data';
import { matchesCategoryPath } from '../features/products/catalog';
import type {
  Budget,
  Category,
  Channel,
  Creator,
  Order,
  AttributionRecord,
  Workflow,
} from '@longdao/contracts';

export interface MockRequestOptions {
  latencyMs?: number;
  fail?: boolean;
  empty?: boolean;
}

type Request<T> = T & MockRequestOptions;

export interface MockApi {
  products: { list(filters: Request<ProductFilters>): Promise<Product[]> };
  videos: { list(filters: Request<VideoFilters>): Promise<VideoMaterial[]> };
  content: { generate(input: Request<FissionInput>): Promise<FissionAsset[]> };
  campaigns: {
    save(input: Request<CampaignDraft>): Promise<Campaign>;
    launch(id: string, options?: MockRequestOptions): Promise<Campaign>;
    list(options?: MockRequestOptions): Promise<CampaignSummary[]>;
    orders(id: string, options?: MockRequestOptions): Promise<Order[]>;
    attributions(id: string, options?: MockRequestOptions): Promise<AttributionRecord[]>;
  };
  assets: { list(options?: MockRequestOptions): Promise<PlatformAsset[]> };
  generationTasks: { list(input?: GenerationTaskListInput): Promise<GenerationTask[]>; get(id: string, options?: MockRequestOptions): Promise<GenerationTask>; cancel(id: string, options?: MockRequestOptions): Promise<GenerationTask>; retry(id: string, options?: MockRequestOptions): Promise<GenerationTask> };
  prompts: {
    list(input?: PromptTemplateListInput & MockRequestOptions): Promise<PromptTemplate[]>;
    get(id: string, options?: MockRequestOptions): Promise<PromptTemplate>;
    create(input: PromptTemplateCreateInput & MockRequestOptions): Promise<PromptTemplate>;
    update(id: string, input: PromptTemplateUpdateInput & MockRequestOptions): Promise<PromptTemplate>;
    createVersion(id: string, input: PromptVersionCreateInput & MockRequestOptions): Promise<PromptVersion>;
    remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
  };
  analytics: {
    get(input: Request<AnalyticsQuery>): Promise<AnalyticsReport>;
    campaignPerformance(options?: MockRequestOptions): Promise<CampaignPerformanceReport>;
    export(period: string, options?: MockRequestOptions): Promise<string>;
    aiCost(options?: MockRequestOptions): Promise<AiCostReport>;
    views: {
      list(input?: Request<AnalyticsViewListInput>): Promise<AnalyticsView[]>;
      get(id: string, options?: MockRequestOptions): Promise<AnalyticsView>;
      save(input: Request<AnalyticsViewCreateInput>): Promise<AnalyticsView>;
      update(id: string, input: Request<AnalyticsViewUpdateInput>): Promise<AnalyticsView>;
      remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
    };
  };
  finance: { get(options?: MockRequestOptions): Promise<FinanceReport> };
  dashboard: { get(options?: MockRequestOptions): Promise<DashboardSnapshot> };
  platformConnections: {
    list(input?: PlatformConnectionListInput): Promise<PlatformConnection[]>;
    create(input: PlatformConnectionCreateInput): Promise<PlatformConnection>;
    authorize(id: string, options?: MockRequestOptions): Promise<PlatformConnection>;
    refreshAuthorized(id: string, options?: MockRequestOptions): Promise<PlatformConnection>;
    revoke(id: string, options?: MockRequestOptions): Promise<PlatformConnection>;
    sync(id: string, options?: MockRequestOptions): Promise<PlatformConnectionSyncStatus>;
    syncMaterials(id: string, options?: MockRequestOptions): Promise<PlatformConnectionSyncMaterialsResult>;
    syncStatus(id: string, options?: MockRequestOptions): Promise<PlatformConnectionSyncStatus>;
  };
  workflows: { list(options?: MockRequestOptions): Promise<Workflow[]> };
  reviews: { summary(options?: MockRequestOptions): Promise<ReviewSummary> };
  categories: { list(options?: MockRequestOptions): Promise<Category[]> };
  channels: { list(options?: MockRequestOptions): Promise<Channel[]> };
  creators: { list(options?: MockRequestOptions): Promise<Creator[]> };
  orders: { list(options?: MockRequestOptions): Promise<Order[]>; refund(id: string, input: Request<OrderRefundInput>): Promise<Order> };
  budgets: { list(options?: MockRequestOptions): Promise<Budget[]> };
}


const videos: readonly VideoMaterial[] = [
  { id: 'v1', productId: 'p1', title: '黄皮腮红怎么选？这块真的显白', creatorName: '小敏的美妆日记', platform: '抖音', views: 3800000, conversionRate: 8.9, durationSeconds: 42 },
  { id: 'v2', productId: 'p1', title: '通勤妆容五分钟搞定', creatorName: 'Luna老师', platform: '抖音', views: 2100000, conversionRate: 7.6, durationSeconds: 35 },
  { id: 'v3', productId: 'p3', title: '防晒伞测评：真的能降温吗', creatorName: '户外研究所', platform: '小红书', views: 1800000, conversionRate: 6.4, durationSeconds: 62 },
  { id: 'v4', productId: 'p4', title: '一杯咖啡的三种喝法', creatorName: '咖啡实验室', platform: '抖音', views: 960000, conversionRate: 5.9, durationSeconds: 48 },
  { id: 'v5', productId: 'p2', title: '双抗精华空瓶分享', creatorName: '护肤阿姨', platform: '快手', views: 760000, conversionRate: 5.2, durationSeconds: 55 },
];

const now = (dayOffset = 0): string => new Date(Date.UTC(2026, 0, 10 + dayOffset)).toISOString();

const mockCategories: Category[] = [
  { id: 'cat-1', workspaceId: 'ws-1', parentId: null, name: '美妆', slug: 'beauty', level: 1, sortOrder: 1, status: 'active', createdAt: now(0), updatedAt: now(0) },
  { id: 'cat-2', workspaceId: 'ws-1', parentId: 'cat-1', name: '腮红', slug: 'blush', level: 2, sortOrder: 1, status: 'active', createdAt: now(0), updatedAt: now(0) },
];

const mockChannels: Channel[] = [
  { id: 'chn-douyin', workspaceId: 'ws-1', code: 'douyin', name: '抖音', status: 'active', metadata: { color: '#fe2c55' }, createdAt: now(0), updatedAt: now(0) },
  { id: 'chn-xiaohongshu', workspaceId: 'ws-1', code: 'xiaohongshu', name: '小红书', status: 'active', metadata: { color: '#ff2442' }, createdAt: now(0), updatedAt: now(0) },
];

const mockCreators: Creator[] = [
  { id: 'creator-1', workspaceId: 'ws-1', externalId: 'dy_1001', displayName: '小敏的美妆日记', platform: '抖音', tier: '头部达人', followerCount: 1280000, metadata: { vertical: '美妆' }, createdAt: now(0), updatedAt: now(0) },
  { id: 'creator-2', workspaceId: 'ws-1', externalId: 'xhs_2002', displayName: 'Luna老师', platform: '小红书', tier: '腰部达人', followerCount: 620000, metadata: { vertical: '美妆' }, createdAt: now(0), updatedAt: now(0) },
];

const mockOrders: Order[] = [
  {
    id: 'order-1',
    workspaceId: 'ws-1',
    platform: '抖音',
    externalOrderId: 'dy-order-9001',
    productId: 'p1',
    campaignId: null,
    amount: 199,
    currency: 'CNY',
    status: 'paid',
    refundAmount: 0,
    orderedAt: now(0),
    createdAt: now(1),
    updatedAt: now(1),
  },
];

const mockBudgets: Budget[] = [
  {
    id: 'budget-1',
    workspaceId: 'ws-1',
    campaignId: 'campaign-1',
    channel: 'douyin',
    amount: 50000,
    spent: 23000,
    startAt: now(0),
    endAt: null,
    status: 'active',
    createdAt: now(0),
    updatedAt: now(1),
  },
];

function mockReviewSummary(): ReviewSummary {
  return {
    categories: [
      { type: 'video', count: 2 },
      { type: 'campaign', count: 1 },
      { type: 'generation', count: 3 },
    ],
    total: 6,
    generatedAt: new Date().toISOString(),
  };
}

const mockWorkflows: Workflow[] = [
  {
    id: 'workflow-1',
    workspaceId: 'ws-1',
    type: 'batch-fission',
    status: 'draft',
    currentStepId: null,
    productId: 'p1',
    videoId: 'v1',
    campaignId: null,
    createdBy: 'user-1',
    createdAt: now(1),
    updatedAt: now(1),
  },
];

const mockAnalyticsViews: AnalyticsView[] = [
  {
    id: 'view-1',
    workspaceId: 'ws-1',
    name: '近30天ROI趋势',
    viewType: 'line',
    config: { metric: 'roi', period: '30d' },
    createdBy: 'user-1',
    createdAt: now(0),
    updatedAt: now(0),
  },
];

const mockPrompts: PromptTemplate[] = [
  {
    id: 'prompt-1',
    workspaceId: 'ws-1',
    name: '镜头拆解分析',
    kind: 'frame-analysis',
    description: '从爆款视频中提取分镜结构与卖点节奏',
    status: 'active',
    createdBy: 'user-1',
    createdAt: now(0),
    updatedAt: now(0),
    latestVersion: {
      id: 'pv-11', workspaceId: 'ws-1', templateId: 'prompt-1', version: 2,
      systemPrompt: '你是短视频爆款拆解专家。', userPrompt: '请拆解 {{videoTitle}} 的分镜与卖点。',
      variables: ['videoTitle'], changelog: '增加变量 videoTitle', createdBy: 'user-1', createdAt: now(0),
    },
  },
  {
    id: 'prompt-2',
    workspaceId: 'ws-1',
    name: '产品卖点口播',
    kind: 'product-video',
    description: '根据商品信息生成口播脚本',
    status: 'active',
    createdBy: 'user-1',
    createdAt: now(0),
    updatedAt: now(0),
    latestVersion: {
      id: 'pv-21', workspaceId: 'ws-1', templateId: 'prompt-2', version: 1,
      systemPrompt: '你是直播带货口播文案写手。', userPrompt: '为 {{productName}} 写一段口播。',
      variables: ['productName'], changelog: '初始版本', createdBy: 'user-1', createdAt: now(0),
    },
  },
];

const mockPromptVersions: Record<string, PromptVersion[]> = {
  'prompt-1': [
    {
      id: 'pv-11', workspaceId: 'ws-1', templateId: 'prompt-1', version: 2,
      systemPrompt: '你是短视频爆款拆解专家。', userPrompt: '请拆解 {{videoTitle}} 的分镜与卖点。',
      variables: ['videoTitle'], changelog: '增加变量 videoTitle', createdBy: 'user-1', createdAt: now(0),
    },
    {
      id: 'pv-10', workspaceId: 'ws-1', templateId: 'prompt-1', version: 1,
      systemPrompt: '你是短视频拆解助手。', userPrompt: '拆解视频分镜。',
      variables: [], changelog: '初始版本', createdBy: 'user-1', createdAt: now(-1),
    },
  ],
  'prompt-2': [
    {
      id: 'pv-21', workspaceId: 'ws-1', templateId: 'prompt-2', version: 1,
      systemPrompt: '你是直播带货口播文案写手。', userPrompt: '为 {{productName}} 写一段口播。',
      variables: ['productName'], changelog: '初始版本', createdBy: 'user-1', createdAt: now(0),
    },
  ],
};

const mockAiCostReport = (): AiCostReport => ({
  workspaceId: 'ws-1',
  generatedAt: new Date().toISOString(),
  summary: { totalTasks: 146, totalSucceeded: 138, totalFailed: 8, totalCostAmount: 42.8, currency: 'CNY' },
  items: [
    { provider: 'doubao', model: 'seed-1.6', promptVersion: 'v2', tasks: 82, succeeded: 80, failed: 2, costAmount: 21.4, costCurrency: 'CNY' },
    { provider: 'openai', model: 'gpt-4o', promptVersion: 'v1', tasks: 64, succeeded: 58, failed: 6, costAmount: 21.4, costCurrency: 'CNY' },
  ],
});

const mockAttributions: AttributionRecord[] = [
  {
    id: 'attribution-1',
    workspaceId: 'ws-1',
    orderId: 'order-1',
    campaignId: 'campaign-1',
    videoMaterialId: 'v1',
    clickWindowDays: 7,
    viewWindowDays: 1,
    attributionType: 'click',
    attributedAt: now(0),
    metadata: { channel: 'douyin' },
    createdAt: now(1),
  },
];

const emptyCampaignPerformance = (): CampaignPerformanceReport => ({
  workspaceId: 'ws-1',
  currency: 'CNY',
  timezone: 'Asia/Shanghai',
  generatedAt: new Date().toISOString(),
  summary: { spend: 0, storedGmv: 0, netGmv: 0, grossGmv: 0, refundAmount: 0, refundRate: 0, orders: 0, roi: 0 },
  items: [],
});

const campaignPerformance = (): CampaignPerformanceReport => ({
  workspaceId: 'ws-1',
  currency: 'CNY',
  timezone: 'Asia/Shanghai',
  generatedAt: new Date().toISOString(),
  summary: { spend: 520000, storedGmv: 1710000, netGmv: 1680000, grossGmv: 1710000, refundAmount: 30000, refundRate: 1.75, orders: 28640, roi: 3.23 },
  items: [
    { id: 'c1', name: '国货护肤-达人切片', status: 'active', spend: 320000, storedGmv: 1050000, orders: 18200, netGmv: 1038000, grossGmv: 1050000, refundAmount: 12000, refundRate: 1.14, roi: 3.24, updatedAt: new Date().toISOString() },
    { id: 'c2', name: '防晒伞-直播切片', status: 'paused', spend: 200000, storedGmv: 660000, orders: 10440, netGmv: 642000, grossGmv: 660000, refundAmount: 18000, refundRate: 2.73, roi: 3.21, updatedAt: new Date().toISOString() },
  ],
});

const delay = (latencyMs = 0) => latencyMs > 0 ? new Promise<void>((resolve) => window.setTimeout(resolve, latencyMs)) : Promise.resolve();

async function respond<T>(options: MockRequestOptions | undefined, value: () => T): Promise<T> {
  await delay(options?.latencyMs);
  if (options?.fail) throw new Error('Mock API request failed');
  return value();
}

const emptyAnalyticsReport = (): AnalyticsReport => ({
  summary: { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0 },
  contentFunnel: [], trafficFunnel: [], roiTrend: [], channelContribution: [], suggestions: [],
});

const analyticsReport = (): AnalyticsReport => ({
  summary: { gmv: 4820000, orders: 28640, spend: 1260000, roi: 3.85, refundRate: 1.8 },
  contentFunnel: [
    { label: '选品池', value: 100, color: '#fe2c55' }, { label: '视频匹配', value: 64, color: '#ff8a00' },
    { label: '裂变生成', value: 38, color: '#2563eb' }, { label: '成交', value: 22, color: '#00b853' },
  ],
  trafficFunnel: [
    { label: '曝光', value: 100, color: '#fe2c55' }, { label: '点击', value: 64, color: '#ff8a00' },
    { label: '加购', value: 38, color: '#2563eb' }, { label: '成交', value: 22, color: '#00b853' },
  ],
  roiTrend: [{ label: 'ROI', color: '#fe2c55', points: [{ label: '05-01', value: 2.9 }, { label: '05-15', value: 3.3 }, { label: '05-30', value: 3.85 }] }],
  channelContribution: [
    { label: '抖音', value: 62, color: '#fe2c55' }, { label: '小红书', value: 21, color: '#ff8a00' },
    { label: '快手', value: 11, color: '#2563eb' }, { label: '视频号', value: 6, color: '#00b853' },
  ],
  suggestions: [
    { id: 's1', title: '增加国货护肤赛道预算', description: '25-30 岁女性 CTR 高出均值 42%，预计提升 GMV 15-20%。', severity: 'critical', applied: false },
    { id: 's2', title: '降低夜间低效时段出价', description: '凌晨 2-6 点转化率低于均值 38%，建议下调出价或暂停。', severity: 'warning', applied: false },
    { id: 's3', title: '补充“场景种草”素材', description: '场景种草素材占比仅 20%，提升后预计曝光提升 12%。', severity: 'info', applied: false },
  ],
});

function mockGenerationTask(id: string): GenerationTask {
  const nowIso = new Date().toISOString();
  return { id, type: 'batch-fission', status: 'queued', progress: 0, productId: '', videoId: '', createdAt: nowIso, updatedAt: nowIso };
}

function mockAnalyticsCsv(): string {
  const rows = [
    ['计划名称', '状态', '预算(分)', '消耗(分)', 'GMV(分)', 'ROI', '创建日期'],
    ['国货护肤-达人切片', 'active', 320000, 320000, 1050000, 3.24, '2026-01-10'],
    ['防晒伞-直播切片', 'paused', 200000, 200000, 660000, 3.21, '2026-01-08'],
    ['合计', '', 520000, 520000, 1710000, 3.23, ''],
  ];
  return '\uFEFF' + rows.map((row) => row.join(',')).join('\n') + '\n';
}

export function createMockApi(): MockApi {
  const campaigns = new Map<string, Campaign>();
  const generationTasks = new Map<string, GenerationTask>();
  let nextCampaignId = 1;

  return {
    products: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        return [...top20Products].filter((product) =>
          matchesCategoryPath(product, filters.categoryPath) &&
          (!keyword || product.name.toLocaleLowerCase().includes(keyword)) &&
          (!filters.priceRange || filters.priceRange === '全部GMV' || (filters.priceRange === '0-50K' ? product.gmv < 50000 : filters.priceRange === '50-200K' ? product.gmv >= 50000 && product.gmv < 200000 : filters.priceRange === '200-500K' ? product.gmv >= 200000 && product.gmv <= 500000 : product.gmv > 500000)),
        ).sort((left, right) => filters.leaderboard === 'settlement' ? (right.settlement ?? 0) - (left.settlement ?? 0) : filters.leaderboard === 'gmv' ? right.gmv - left.gmv : filters.leaderboard === 'sales' ? right.sales - left.sales : filters.leaderboard === 'growth' ? right.growth - left.growth : (right.score ?? right.gmv * right.conversionRate) - (left.score ?? left.gmv * left.conversionRate));
      }),
    },
    videos: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        const filtered = videos.filter((video) =>
          (!filters.platform || filters.platform === '全部平台' || video.platform === filters.platform) &&
          (!keyword || `${video.title} ${video.creatorName}`.toLocaleLowerCase().includes(keyword)) &&
          (!filters.creatorLevel || filters.creatorLevel === '全部达人' || (filters.creatorLevel === '头部达人' ? video.views >= 1000000 : filters.creatorLevel === '腰部达人' ? video.views >= 100000 && video.views < 1000000 : video.views < 100000)) &&
          (!filters.duration || filters.duration === '全部时长' || (filters.duration === '15秒以内' ? video.durationSeconds <= 15 : filters.duration === '15-30秒' ? video.durationSeconds > 15 && video.durationSeconds <= 30 : filters.duration === '30-60秒' ? video.durationSeconds > 30 && video.durationSeconds <= 60 : video.durationSeconds > 60)),
        );
        return [...filtered].sort((left, right) => filters.sort === 'views'
          ? right.views - left.views
          : filters.sort === 'conversion'
            ? right.conversionRate - left.conversionRate
            : right.conversionRate - left.conversionRate);
      }),
    },
    content: {
      generate: (input) => respond(input, () => {
        if (input.empty) return [];
        return Array.from({ length: Math.max(0, Math.min(20, input.count)) }, (_, index): FissionAsset => ({
          id: `fission-${input.productId}-${input.videoId}-${index + 1}`,
          productId: input.productId,
          videoId: input.videoId,
          version: 1,
          title: `裂变视频 ${index + 1}`,
        }));
      }),
    },
    campaigns: {
      save: (input) => respond(input, () => {
        const campaign: Campaign = {
          id: `campaign-${nextCampaignId++}`,
          accountId: input.accountId,
          productId: input.productId,
          videoId: input.videoId,
          dailyBudget: input.dailyBudget,
          start: input.start,
          end: input.end,
          targetRoi: input.targetRoi,
          status: 'draft',
          spend: 0,
          views: 0,
          conversion: 0,
          roi: 0,
        };
        campaigns.set(campaign.id, campaign);
        return campaign;
      }),
      launch: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const launched: Campaign = { ...campaign, status: 'running', spend: Math.round(campaign.dailyBudget * 0.18), views: 286000, conversion: 2.8, roi: 3.2 };
        campaigns.set(id, launched);
        return launched;
      }),
      list: (options) => respond(options, () => [...campaigns.values()].map((item) => ({
        id: item.id,
        productId: item.productId,
        videoId: item.videoId,
        status: item.status,
        budget: item.dailyBudget,
      }))),
      orders: (id, options) => respond(options, () => options?.empty ? [] : mockOrders.filter((order) => order.campaignId === id)),
      attributions: (id, options) => respond(options, () => options?.empty ? [] : mockAttributions.filter((item) => item.campaignId === id)),
    },
    assets: {
      list: (options) => respond(options, () => []),
    },
    generationTasks: {
      list: (input) => respond(input, () => {
        if (input?.empty) return [];
        if (!generationTasks.has('task-1')) generationTasks.set('task-1', mockGenerationTask('task-1'));
        return Array.from(generationTasks.values());
      }),
      get: (id, options) => respond(options, () => {
        if (options?.empty) throw new Error('Mock generation task not found');
        const current = generationTasks.get(id) ?? mockGenerationTask(id);
        generationTasks.set(id, current);
        return current;
      }),
      cancel: (id, options) => respond(options, () => {
        const current = generationTasks.get(id) ?? mockGenerationTask(id);
        const updated = { ...current, status: 'cancelled', progress: 0, updatedAt: new Date().toISOString() };
        generationTasks.set(id, updated);
        return updated;
      }),
      retry: (id, options) => respond(options, () => {
        const current = generationTasks.get(id) ?? mockGenerationTask(id);
        const updated = { ...current, status: 'queued', progress: 0, updatedAt: new Date().toISOString() };
        generationTasks.set(id, updated);
        return updated;
      }),
    },
    prompts: {
      list: (input) => respond(input, () => {
        if (input?.empty) return [];
        return mockPrompts.filter((item) => (!input?.kind || item.kind === input.kind) && (!input?.status || item.status === input.status));
      }),
      get: (id, options) => respond(options, () => {
        const template = mockPrompts.find((item) => item.id === id);
        if (!template) throw new Error('Mock prompt template not found');
        return { ...template, versions: mockPromptVersions[id] ?? [] };
      }),
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const id = `prompt-${Date.now()}`;
        const template: PromptTemplate = {
          id,
          workspaceId: 'ws-1',
          name: input.name,
          kind: input.kind,
          description: input.description ?? null,
          status: 'active',
          createdBy: 'user-1',
          createdAt: nowIso,
          updatedAt: nowIso,
          latestVersion: {
            id: `pv-${Date.now()}`, workspaceId: 'ws-1', templateId: id, version: 1,
            systemPrompt: input.systemPrompt ?? '', userPrompt: input.userPrompt ?? '',
            variables: input.variables ?? [], changelog: input.changelog ?? null, createdBy: 'user-1', createdAt: nowIso,
          },
        };
        mockPrompts.unshift(template);
        mockPromptVersions[id] = template.latestVersion ? [template.latestVersion] : [];
        return template;
      }),
      update: (id, input) => respond(input, () => {
        const index = mockPrompts.findIndex((item) => item.id === id);
        if (index < 0) throw new Error('Mock prompt template not found');
        const current = mockPrompts[index];
        const updated: PromptTemplate = {
          ...current,
          name: input.name ?? current.name,
          description: input.description !== undefined ? input.description : current.description,
          status: input.status ?? current.status,
          updatedAt: new Date().toISOString(),
        };
        mockPrompts[index] = updated;
        return updated;
      }),
      createVersion: (id, input) => respond(input, () => {
        const template = mockPrompts.find((item) => item.id === id);
        if (!template) throw new Error('Mock prompt template not found');
        const versions = mockPromptVersions[id] ?? [];
        const version: PromptVersion = {
          id: `pv-${Date.now()}`,
          workspaceId: 'ws-1',
          templateId: id,
          version: (template.latestVersion?.version ?? versions.length) + 1,
          systemPrompt: input.systemPrompt ?? '',
          userPrompt: input.userPrompt ?? '',
          variables: input.variables ?? [],
          changelog: input.changelog ?? null,
          createdBy: 'user-1',
          createdAt: new Date().toISOString(),
        };
        mockPromptVersions[id] = [version, ...versions];
        template.latestVersion = version;
        return version;
      }),
      remove: (id, options) => respond(options, () => {
        const index = mockPrompts.findIndex((item) => item.id === id);
        if (index >= 0) mockPrompts.splice(index, 1);
        delete mockPromptVersions[id];
        return { deleted: true, id };
      }),
    },
    analytics: {
      get: (input) => respond(input, () => input.empty ? emptyAnalyticsReport() : analyticsReport()),
      campaignPerformance: (options) => respond(options, () => options?.empty ? emptyCampaignPerformance() : campaignPerformance()),
      export: (_period, options) => respond(options, () => {
        if (options?.empty) return '\uFEFF计划名称,状态,预算(分),消耗(分),GMV(分),ROI,创建日期\n合计,,,,,,\n';
        return mockAnalyticsCsv();
      }),
      aiCost: (options) => respond(options, () => options?.empty ? { workspaceId: 'ws-1', generatedAt: new Date().toISOString(), summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] } : mockAiCostReport()),
      views: {
        list: (input) => respond(input, () => input?.empty ? [] : mockAnalyticsViews.filter((view) => !input?.viewType || view.viewType === input.viewType)),
        get: (id, options) => respond(options, () => {
          const view = mockAnalyticsViews.find((item) => item.id === id);
          if (!view) throw new Error('Mock analytics view not found');
          return view;
        }),
        save: (input) => respond(input, () => {
          const now = new Date().toISOString();
          const view = {
            id: `view-${++nextCampaignId}`,
            workspaceId: 'ws-1',
            name: input.name,
            viewType: input.viewType,
            config: input.config,
            createdBy: 'user-1',
            createdAt: now,
            updatedAt: now,
          };
          mockAnalyticsViews.push(view);
          return view;
        }),
        update: (id, input) => respond(input, () => {
          const index = mockAnalyticsViews.findIndex((item) => item.id === id);
          if (index < 0) throw new Error('Mock analytics view not found');
          const current = mockAnalyticsViews[index];
          const view = {
            ...current,
            name: input.name ?? current.name,
            viewType: input.viewType ?? current.viewType,
            config: input.config ?? current.config,
            updatedAt: new Date().toISOString(),
          };
          mockAnalyticsViews[index] = view;
          return view;
        }),
        remove: (id, options) => respond(options, () => {
          const index = mockAnalyticsViews.findIndex((item) => item.id === id);
          if (index >= 0) mockAnalyticsViews.splice(index, 1);
          return { deleted: true, id };
        }),
      },
    },
    dashboard: {
      get: (options) => respond(options, () => ({
        gmv: 4820000,
        orders: 28640,
        spend: 1260000,
        roi: 3.85,
        refundRate: 1.8,
        productCount: 128,
        activeCampaignCount: 3,
        pendingMaterialCount: 5,
      })),
    },
    finance: {
      get: (options) => respond(options, () => ({
        summary: { budget: 2400000, spend: 1260000, gmv: 4820000, roi: 3.85 },
        items: [...campaigns.values()].map((item) => ({
          id: item.id,
          name: item.productId,
          budget: item.dailyBudget,
          spend: item.spend,
          gmv: Math.round(item.spend * (item.roi || 3.2)),
          roi: item.roi || 3.2,
          status: item.status,
        })),
      })),
    },
    workflows: {
      list: (options) => respond(options, () => options?.empty ? [] : mockWorkflows),
    },
    reviews: {
      summary: (options) => respond(options, () => options?.empty ? { categories: [], total: 0, generatedAt: new Date().toISOString() } : mockReviewSummary()),
    },
    categories: {
      list: (options) => respond(options, () => options?.empty ? [] : mockCategories),
    },
    channels: {
      list: (options) => respond(options, () => options?.empty ? [] : mockChannels),
    },
    creators: {
      list: (options) => respond(options, () => options?.empty ? [] : mockCreators),
    },
    orders: {
      list: (options) => respond(options, () => options?.empty ? [] : mockOrders),
      refund: (id, input) => respond(input, () => {
        const index = mockOrders.findIndex((order) => order.id === id);
        if (index < 0) throw new Error('Mock order not found');
        const current = mockOrders[index];
        const refundAmount = input.refundAmount ?? current.amount - current.refundAmount;
        const updated = {
          ...current,
          status: input.status,
          refundAmount: current.refundAmount + refundAmount,
          updatedAt: new Date().toISOString(),
        };
        mockOrders[index] = updated;
        return updated;
      }),
    },
    budgets: {
      list: (options) => respond(options, () => options?.empty ? [] : mockBudgets),
    },    platformConnections: {
      list: (input) => respond(input, () => []),
      create: (input) => respond(undefined, () => {
        const now = new Date().toISOString();
        return {
          id: `platform-connection-${nextCampaignId++}`,
          platformCode: input.platformCode,
          displayName: input.displayName,
          status: 'pending_authorization',
          authState: 'unauthorized',
          lastSyncAt: null,
          lastError: null,
          metadata: input.metadata,
          createdAt: now,
          updatedAt: now,
        };
      }),
      authorize: (id, options) => respond(options, () => ({
        id, platformCode: 'douyin', displayName: '抖音账号', status: 'authorized', authState: 'authorized', lastSyncAt: null, lastError: null,
      })),
      refreshAuthorized: (id, options) => respond(options, () => ({
        id, platformCode: 'douyin', displayName: '抖音账号', status: 'authorized', authState: 'authorized', lastSyncAt: new Date().toISOString(), lastError: null,
      })),
      revoke: (id, options) => respond(options, () => ({
        id, platformCode: 'douyin', displayName: '抖音账号', status: 'revoked', authState: 'revoked', lastSyncAt: null, lastError: null,
      })),
      sync: (id, options) => respond(options, () => ({
        id, status: 'syncing', lastSyncAt: null, lastError: null,
      })),
      syncMaterials: (id, options) => respond(options, () => ({
        accepted: true,
        jobId: 'mock-material-job',
        connectionId: id,
        platformCode: 'douyin',
      })),
      syncStatus: (id, options) => respond(options, () => ({
        id, status: 'idle', lastSyncAt: null, lastError: null,
      })),
    },
  };
}

export const mockApi = createMockApi();
