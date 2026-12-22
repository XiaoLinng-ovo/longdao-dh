import { buyinHotVideos } from './buyin-hot-videos';
import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignRules,
  CampaignDraft,
  CampaignSummary,
  CampaignMetricListInput,
  CampaignMetricSummary,
  DashboardSnapshot,
  FissionAsset,
  FissionInput,
  FinanceReport,
  GenerationTask,
  GenerationVersion,
  GenerationTaskListInput,
  GenerationTaskCreateInput,
  GenerationVersionCreateInput,
  PlatformAsset,
  PlatformAssetStatusInput,
  PlatformAssetUploadInput,
  PlatformAssetUploadUrl,
  PlatformConnection,
  PlatformConnectionCreateInput,
  PlatformConnectionListInput,
  PlatformConnectionSyncMaterialsResult,
  PlatformConnectionOrderSyncResult,
  PlatformConnectionSyncStatus,
  WorkspaceSummary,
  CampaignPerformanceReport,
  AnalyticsView,
  AnalyticsViewCreateInput,
  AnalyticsViewListInput,
  AnalyticsViewUpdateInput,
  MetricAggregationResult,
  MetricAggregationRow,
  MetricDimension,
  OrderRefundInput,
  PromptKind,
  PromptStatus,
  PromptTemplate,
  PromptVersion,
  PromptTemplateListInput,
  PromptTemplateCreateInput,
  PromptTemplateUpdateInput,
  PromptVersionCreateInput,
  AiModelConfig,
  AiModelConfigCreateInput,
  AiModelConfigUpdateInput,
  AiModelConnectionTestResult,
  AiModelTestModelsInput,
  AiModelTestModelsResult,
  AiCostReport,
  ReviewSummary,
  Product,
  ProductFilters,
  ProductSelectionCategories,
  ProductSelectionPage,
  ProductSelectionQuery,
  ProductSelectionOption,
  VideoFilters,
  VideoListOptions,
  VideoMaterial,
  RbacRole,
  RbacRoleCreateInput,
  RbacRoleBinding,
  RbacRoleBindingCreateInput,
  RbacAuditLog,
  RbacAuditLogListInput,
  WorkspaceMember,
  WorkspaceMemberCreateInput,
  WorkspaceMemberUpdateInput,
  BrandAccessGrantRecord,
  BrandAccessGrantListInput,
  BrandAccessGrantCreateInput,
  BrandSummary,
  BrandCreateInput,
  ProductSelectionSnapshot,
  AdAccount,
  AdAccountStatus,
  AdAccountCreateInput,
  AdAccountUpdateInput,
  AdAccountListInput,
  AdflowIntelligence,
  AdflowIntelligenceInput,
  BuyinCollectionConfig,
  BuyinCollectionOverview,
  BuyinCollectionRun,
  BuyinCollectionSchedule,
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
  WorkflowStepRecord,
  PaginatedResult,
} from '@longdao/contracts';

export interface MockRequestOptions {
  latencyMs?: number;
  fail?: boolean;
  empty?: boolean;
}

type Request<T> = T & MockRequestOptions;

export interface MockApi {
  products: { list(filters: Request<ProductFilters>): Promise<Product[]> };
  productSelection: {
    categories(input?: Request<{ industry?: string; parentId?: string }>): Promise<ProductSelectionCategories>;
    list(input: Request<ProductSelectionQuery>): Promise<ProductSelectionPage>;
  };
  buyinCollections: {
    categories(options?: MockRequestOptions): Promise<Array<{ id: string; name: string; industryId: string; industryName: string }>>;
    cancel(runId: string, options?: MockRequestOptions): Promise<BuyinCollectionRun>;
    status(options?: MockRequestOptions): Promise<BuyinCollectionOverview>;
    runs(options?: MockRequestOptions): Promise<BuyinCollectionRun[]>;
    start(input?: Request<{ config?: Partial<BuyinCollectionConfig> }>): Promise<BuyinCollectionRun>;
    pause(runId: string, options?: MockRequestOptions): Promise<BuyinCollectionRun>;
    resume(runId: string, options?: MockRequestOptions): Promise<BuyinCollectionRun>;
    saveSchedule(input: Request<{ enabled: boolean; dailyHour?: number; config?: Partial<BuyinCollectionConfig> }>): Promise<BuyinCollectionSchedule>;
  };
  videos: {
    list(filters: Request<VideoFilters> & VideoListOptions): Promise<VideoMaterial[]>;
    getFissionSource(videoId: string, selectedProductIds: string[]): Promise<{ material: VideoMaterial; productId?: string }>;
  };
  selectionSnapshots: {
    list(options?: MockRequestOptions): Promise<ProductSelectionSnapshot[]>;
    create(input: Request<{ name?: string; productIds: string[]; filters?: Record<string, unknown>; sourcePeriod?: string }>): Promise<ProductSelectionSnapshot>;
  };
  content: { generate(input: Request<FissionInput>): Promise<FissionAsset[]> };
  campaigns: {
    save(input: Request<CampaignDraft>): Promise<Campaign>;
    update(id: string, input: Request<Partial<CampaignDraft>>): Promise<Campaign>;
    intelligence(input: Request<AdflowIntelligenceInput>): Promise<AdflowIntelligence>;
    metrics(id: string, input?: Request<CampaignMetricListInput>): Promise<PaginatedResult<CampaignMetricSummary>>;
    submit(id: string, options?: MockRequestOptions): Promise<Campaign>;
    withdraw(id: string, options?: MockRequestOptions): Promise<Campaign>;
    launch(id: string, options?: MockRequestOptions): Promise<Campaign>;
    pause(id: string, options?: MockRequestOptions): Promise<Campaign>;
    resume(id: string, options?: MockRequestOptions): Promise<Campaign>;
    sync(id: string, options?: MockRequestOptions): Promise<Campaign>;
    updateRules(id: string, rules: Partial<CampaignRules> & MockRequestOptions): Promise<Campaign>;
    list(options?: MockRequestOptions & { status?: string; page?: number; pageSize?: number }): Promise<CampaignSummary[]>;
    orders(id: string, options?: MockRequestOptions): Promise<Order[]>;
    attributions(id: string, options?: MockRequestOptions): Promise<AttributionRecord[]>;
  };
  assets: { list(options?: MockRequestOptions): Promise<PlatformAsset[]>; uploadUrl(input: PlatformAssetUploadInput): Promise<PlatformAssetUploadUrl>; uploadVideo(file: File, productId: string | null, title: string, metadata?: Record<string, unknown>): Promise<VideoMaterial>; updateStatus(id: string, input: PlatformAssetStatusInput): Promise<PlatformAsset> };
  generationTasks: {
    list(input?: GenerationTaskListInput): Promise<GenerationTask[]>;
    get(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    versions(id: string, options?: MockRequestOptions): Promise<GenerationVersion[]>;
    createVersion(id: string, input: GenerationVersionCreateInput): Promise<GenerationVersion>;
    cancel(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    retry(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    create(input: GenerationTaskCreateInput & MockRequestOptions): Promise<GenerationTask>;
  };
  aiModels: {
    list(options?: MockRequestOptions): Promise<AiModelConfig[]>;
    create(input: Request<AiModelConfigCreateInput>): Promise<AiModelConfig>;
    update(id: string, input: Request<AiModelConfigUpdateInput>): Promise<AiModelConfig>;
    remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
    testConnection(id: string, options?: MockRequestOptions): Promise<AiModelConnectionTestResult>;
    testModels(input: Request<AiModelTestModelsInput>): Promise<AiModelTestModelsResult>;
  };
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
    export(period: string, options?: MockRequestOptions & { productId?: string }): Promise<string>;
    aiCost(options?: MockRequestOptions): Promise<AiCostReport>;
    views: {
      list(input?: Request<AnalyticsViewListInput>): Promise<AnalyticsView[]>;
      get(id: string, options?: MockRequestOptions): Promise<AnalyticsView>;
      save(input: Request<AnalyticsViewCreateInput>): Promise<AnalyticsView>;
      update(id: string, input: Request<AnalyticsViewUpdateInput>): Promise<AnalyticsView>;
      remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
      result(id: string, options?: MockRequestOptions): Promise<MetricAggregationResult>;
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
    syncOrders(id: string, options?: MockRequestOptions): Promise<PlatformConnectionOrderSyncResult>;
    syncStatus(id: string, options?: MockRequestOptions): Promise<PlatformConnectionSyncStatus>;
  };
  workspaces: {
    list(options?: MockRequestOptions): Promise<WorkspaceSummary[]>;
    select(id: string, options?: MockRequestOptions): Promise<WorkspaceSummary>;
    listMembers(id: string, options?: MockRequestOptions): Promise<WorkspaceMember[]>;
    addMember(id: string, input: Request<WorkspaceMemberCreateInput>): Promise<WorkspaceMember>;
    updateMember(id: string, membershipId: string, input: Request<WorkspaceMemberUpdateInput>): Promise<WorkspaceMember>;
    removeMember(id: string, membershipId: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
  };
  brands: { list(options?: MockRequestOptions): Promise<BrandSummary[]>; create(input: Request<BrandCreateInput>): Promise<BrandSummary> };
  brandAccessGrants: {
    list(input?: Request<BrandAccessGrantListInput>): Promise<PaginatedResult<BrandAccessGrantRecord>>;
    create(input: Request<BrandAccessGrantCreateInput>): Promise<BrandAccessGrantRecord>;
    revoke(id: string, options?: MockRequestOptions): Promise<BrandAccessGrantRecord>;
  };
  workflows: {
    list(options?: MockRequestOptions): Promise<Workflow[]>;
    get(id: string, options?: MockRequestOptions): Promise<Workflow>;
    start(id: string, options?: MockRequestOptions): Promise<Workflow>;
    create(input: Request<{
      type: string;
      productId?: string;
      videoId?: string;
      campaignId?: string;
      steps: Array<{ stepType: string; inputRefs?: Record<string, unknown>; outputRefs?: Record<string, unknown> }>;
    }>): Promise<Workflow>;
    completeStep(id: string, input: { outputRefs?: Record<string, unknown> } & MockRequestOptions): Promise<Workflow>;
    failStep(id: string, input: { errorCode: string; errorMessage?: string } & MockRequestOptions): Promise<Workflow>;
    skipStep(id: string, options?: MockRequestOptions): Promise<Workflow>;
  };
  reviews: {
    summary(options?: MockRequestOptions): Promise<ReviewSummary>;
    listVideos(options?: MockRequestOptions): Promise<VideoMaterial[]>;
    approveVideo(id: string, options?: MockRequestOptions): Promise<VideoMaterial>;
    rejectVideo(id: string, reason: string, options?: MockRequestOptions): Promise<VideoMaterial>;
    listCampaigns(options?: MockRequestOptions): Promise<CampaignSummary[]>;
    approveCampaign(id: string, options?: MockRequestOptions): Promise<CampaignSummary>;
    rejectCampaign(id: string, reason: string, options?: MockRequestOptions): Promise<CampaignSummary>;
    listGenerations(options?: MockRequestOptions): Promise<GenerationTask[]>;
  };
  categories: { list(options?: MockRequestOptions): Promise<Category[]> };
  channels: { list(options?: MockRequestOptions): Promise<Channel[]> };
  creators: { list(options?: MockRequestOptions): Promise<Creator[]> };
  orders: { list(options?: MockRequestOptions): Promise<Order[]>; refund(id: string, input: Request<OrderRefundInput>): Promise<Order> };
  budgets: { list(options?: MockRequestOptions): Promise<Budget[]> };
  adAccounts: {
    list(input?: Request<AdAccountListInput>): Promise<PaginatedResult<AdAccount>>;
    create(input: Request<AdAccountCreateInput>): Promise<AdAccount>;
    get(id: string, options?: MockRequestOptions): Promise<AdAccount>;
    update(id: string, input: Request<AdAccountUpdateInput>): Promise<AdAccount>;
  };
  rbac: {
    roles: { list(options?: MockRequestOptions): Promise<RbacRole[]>; create(input: Request<RbacRoleCreateInput>): Promise<RbacRole> };
    roleBindings: { list(options?: MockRequestOptions): Promise<RbacRoleBinding[]>; create(input: Request<RbacRoleBindingCreateInput>): Promise<RbacRoleBinding> };
    auditLogs: { list(input?: Request<RbacAuditLogListInput>): Promise<PaginatedResult<RbacAuditLog>> };
  };
}


const demoVideos: readonly VideoMaterial[] = [
  { id: 'v1', productId: 'p1', title: '黄皮腮红怎么选？这块真的显白', creatorName: '小敏的美妆日记', platform: '抖音', views: 3800000, conversionRate: 8.9, durationSeconds: 42, sourceUrl: 'https://www.douyin.com/video/7686720915502100850', score: 96, copyrightStatus: 'safe', copyrightHint: '已授权，可直接用于混剪' },
  { id: 'v2', productId: 'p1', title: '通勤妆容五分钟搞定', creatorName: 'Luna老师', platform: '抖音', views: 2100000, conversionRate: 7.6, durationSeconds: 35, score: 93, copyrightStatus: 'review', copyrightHint: '需确认音乐与口播授权' },
  { id: 'v3', productId: 'p3', title: '防晒伞测评：真的能降温吗', creatorName: '户外研究所', platform: '小红书', views: 1800000, conversionRate: 6.4, durationSeconds: 62, score: 89, copyrightStatus: 'risk', copyrightHint: '检测到品牌竞品镜头，建议替换' },
  { id: 'v4', productId: 'p4', title: '一杯咖啡的三种喝法', creatorName: '咖啡实验室', platform: '抖音', views: 960000, conversionRate: 5.9, durationSeconds: 48, score: 88, copyrightStatus: 'review', copyrightHint: '弹幕文字含第三方商品名' },
  { id: 'v5', productId: 'p2', title: '双抗精华空瓶分享', creatorName: '护肤阿姨', platform: '快手', views: 760000, conversionRate: 5.2, durationSeconds: 55, score: 86, copyrightStatus: 'safe', copyrightHint: '授权素材，可安全使用' },
];
const videos: readonly VideoMaterial[] = [...demoVideos, ...buyinHotVideos];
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

const mockAssets: PlatformAsset[] = [
  { id: 'asset-video-1', assetType: 'video', mimeType: 'video/mp4', byteSize: 24800000, durationSeconds: 42, status: 'ready', sourceAssetId: 'v1' },
  { id: 'asset-video-2', assetType: 'video', mimeType: 'video/mp4', byteSize: 18600000, durationSeconds: 35, status: 'ready', sourceAssetId: 'v2' },
  { id: 'asset-thumb-1', assetType: 'thumbnail', mimeType: 'image/webp', byteSize: 128000, durationSeconds: 0, status: 'ready', sourceAssetId: 'v1' },
  { id: 'asset-doc-1', assetType: 'document', mimeType: 'text/csv', byteSize: 20480, durationSeconds: 0, status: 'processing', sourceAssetId: 'export-1' },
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

const mockAdAccounts: AdAccount[] = [
  {
    id: 'ad-account-1',
    workspaceId: 'ws-1',
    platform: 'douyin',
    externalAccountId: 'dy-ad-1001',
    displayName: '抖音主账户',
    status: 'active',
    metadata: { source: 'platform_connection' },
    createdAt: now(0),
    updatedAt: now(1),
  },
  {
    id: 'ad-account-2',
    workspaceId: 'ws-1',
    platform: 'xiaohongshu',
    externalAccountId: 'xhs-ad-2002',
    displayName: '小红书电商账户',
    status: 'paused',
    metadata: {},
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

let mockWorkflows: (Workflow & { steps?: WorkflowStepRecord[] })[] = [
  {
    id: 'workflow-1',
    workspaceId: 'ws-1',
    type: 'batch-fission',
    status: 'running',
    currentStepId: 'step-1',
    productId: 'p1',
    videoId: 'v1',
    campaignId: null,
    createdBy: 'user-1',
    createdAt: now(1),
    updatedAt: now(1),
    steps: [
      { id: 'step-1', workflowId: 'workflow-1', stepOrder: 1, stepType: 'content_fission', status: 'running', inputRefs: {}, outputRefs: {}, errorCode: null, errorMessage: null, startedAt: now(1), completedAt: null, createdAt: now(1), updatedAt: now(1) },
      { id: 'step-2', workflowId: 'workflow-1', stepOrder: 2, stepType: 'review', status: 'pending', inputRefs: {}, outputRefs: {}, errorCode: null, errorMessage: null, startedAt: null, completedAt: null, createdAt: now(1), updatedAt: now(1) },
    ],
  },
];

const MOCK_METRIC_NAMES: Record<string, string> = {
  roi: '整体 ROI',
  content_conversion_rate: '内容转化率',
  budget_usage_rate: '预算使用率',
  material_output_efficiency: '素材产出效率',
};

function mockMetricViewResult(id: string): MetricAggregationResult {
  const view = mockAnalyticsViews.find((item) => item.id === id);
  if (!view) throw new Error('Mock analytics view not found');
  const config = (view.config ?? {}) as Record<string, unknown>;
  const metricKey = typeof config.metric === 'string'
    ? config.metric
    : typeof config.metricKey === 'string'
      ? config.metricKey
      : 'roi';
  const rawGroup = Array.isArray(config.groupBy) ? config.groupBy : Array.isArray(config.dimension) ? config.dimension : [];
  const groupBy = rawGroup.filter((item): item is MetricDimension => typeof item === 'string');
  const dimensionKey = groupBy[0];
  const rows: MetricAggregationRow[] = [
    { dimensions: dimensionKey ? { [dimensionKey]: 'mock-1' } : {}, value: 2.35, minorValue: null },
    { dimensions: dimensionKey ? { [dimensionKey]: 'mock-2' } : {}, value: 1.12, minorValue: null },
  ];
  return {
    metric: {
      key: metricKey,
      name: MOCK_METRIC_NAMES[metricKey] ?? metricKey,
      formula: '归因 GMV / 广告消耗',
      unit: metricKey === 'roi' ? 'ratio' : 'percent',
      aggregation: 'sum',
      currency: 'CNY',
      timezone: 'Asia/Shanghai',
      source: 'campaigns + campaign_metrics + orders',
      attributionWindow: 'click 7d / view 1d',
      dedupRule: 'order_id + attribution_type',
      refundHandling: '退款后净额',
      freshness: 'delayed',
    },
    dimensions: groupBy,
    rows,
    totalRow: { dimensions: {}, value: 1.74, minorValue: null },
    warnings: [],
    generatedAt: new Date().toISOString(),
    query: {
      workspaceId: view.workspaceId,
      from: null,
      to: null,
      groupBy,
      connectionId: null,
      productId: null,
      campaignId: null,
    },
  };
}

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

const mockAiModels: AiModelConfig[] = [
  {
    id: 'ai-model-1',
    workspaceId: 'ws-1',
    name: 'DeepSeek 默认模型',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    hasApiKey: false,
    apiKeyMasked: '',
    model: 'deepseek-chat',
    enabled: true,
    isDefault: true,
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

function cloneWorkflow(workflow: Workflow & { steps?: WorkflowStepRecord[] }): Workflow & { steps?: WorkflowStepRecord[] } {
  return { ...workflow, steps: workflow.steps?.map((step) => ({ ...step })) };
}

function updateMockWorkflow(id: string, updater: (workflow: Workflow & { steps?: WorkflowStepRecord[] }) => void): Workflow {
  const index = mockWorkflows.findIndex((workflow) => workflow.id === id);
  if (index < 0) throw new Error('Mock workflow not found');
  const next = cloneWorkflow(mockWorkflows[index]);
  updater(next);
  next.updatedAt = new Date().toISOString();
  mockWorkflows[index] = next;
  return cloneWorkflow(next);
}

function advanceMockWorkflow(workflow: Workflow & { steps?: WorkflowStepRecord[] }, currentStep: WorkflowStepRecord): void {
  const next = workflow.steps?.filter((step) => step.stepOrder > currentStep.stepOrder).find((step) => step.status === 'pending');
  if (next) {
    workflow.status = 'running';
    workflow.currentStepId = next.id;
    next.status = 'running';
    next.startedAt = new Date().toISOString();
  } else {
    workflow.status = 'succeeded';
    workflow.currentStepId = workflow.steps?.slice(-1)[0]?.id ?? workflow.currentStepId;
  }
}

function updateMockWorkflowStep(id: string, updater: (workflow: Workflow & { steps?: WorkflowStepRecord[] }, step: WorkflowStepRecord) => void): Workflow {
  const workflowIndex = mockWorkflows.findIndex((workflow) => workflow.steps?.some((step) => step.id === id));
  if (workflowIndex < 0) throw new Error('Mock workflow step not found');
  const next = cloneWorkflow(mockWorkflows[workflowIndex]);
  const step = next.steps?.find((candidate) => candidate.id === id);
  if (!step) throw new Error('Mock workflow step not found');
  updater(next, step);
  step.updatedAt = new Date().toISOString();
  next.updatedAt = new Date().toISOString();
  mockWorkflows[workflowIndex] = next;
  return cloneWorkflow(next);
}

const mockAnalyticsMeta = (period = '近7天'): AnalyticsReport['meta'] => {
  const now = new Date().toISOString();
  const build = (key: string, name: string, formula: string, unit: string, source: string): NonNullable<AnalyticsReport['meta']>['metrics']['overallRoi'] => ({
    key, name, formula, unit, period, source, updatedAt: now, freshness: 'realtime', realtime: true,
  });
  return {
    period, periodStart: 'now() - 7 days', periodEnd: 'now()', timezone: 'Asia/Shanghai', currency: 'CNY', generatedAt: now,
    metrics: {
      overallRoi: build('overall_roi', '整体 ROI', '归因 GMV / 广告消耗', 'ratio', 'orders + campaigns.spend'),
      contentConversionRate: build('content_conversion_rate', '内容转化率', '成交订单 / 视频点击', 'percent', 'orders + video_materials.views'),
      budgetUsageRate: build('budget_usage_rate', '预算使用率', '已消耗 / 总预算', 'percent', 'campaigns.spend + campaigns.total_budget'),
      materialOutputEfficiency: build('material_output_efficiency', '素材产出效率', '有效素材数 / 生成任务数', 'ratio', 'video_materials + generation_tasks'),
    },
  };
};

const emptyAnalyticsReport = (): AnalyticsReport => ({
  summary: { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0 },
  contentFunnel: [], trafficFunnel: [], roiTrend: [], channelContribution: [], suggestions: [],
  meta: mockAnalyticsMeta(),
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
  meta: mockAnalyticsMeta(),
});

function mockGenerationVersions(taskId: string): GenerationVersion[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: `${taskId}-version-2`,
      taskId,
      version: 2,
      origin: 'manual-edit',
      provider: 'mock-openai',
      model: 'gpt-4o-mini-mock',
      promptVersion: 'storyboard-v2',
      inputAssetIds: ['asset-frame-1'],
      outputAssetIds: [],
      parameters: {
        sourceContext: { productId: '', videoId: '', inputAssetId: 'asset-frame-1' },
        aiStructuredOutput: {
          title: '轻透底妆 30 秒种草',
          durationSeconds: 30,
          shots: [
            { index: 1, timeRange: '0-3s', visual: '近景展示产品质地', subtitle: '一推就开，轻薄不闷', voiceover: '底妆总卡粉？试试这个轻薄质地。', camera: '缓慢推近', transition: '叠化' },
            { index: 2, timeRange: '3-12s', visual: '上脸前后对比', subtitle: '自然提亮，全天服帖', voiceover: '上脸自然提亮，通勤一整天也服帖。', camera: '固定机位', transition: '硬切' },
          ],
          musicSuggestion: '轻快节奏的流行纯音乐',
          publishCopy: '轻薄底妆实测，通勤党也能拥有自然好气色。',
        },
        aiText: '已生成分镜脚本',
        upstreamAnalysis: { hook: '底妆卡粉的姐妹先别走' },
      },
      cost: 0.018,
      createdBy: 'user-1',
      createdAt: nowIso,
    },
    {
      id: `${taskId}-version-1`,
      taskId,
      version: 1,
      origin: 'generated',
      provider: 'mock-openai',
      model: 'gpt-4o-mini-mock',
      promptVersion: 'frame-analysis-v1',
      inputAssetIds: ['asset-frame-1'],
      outputAssetIds: [],
      parameters: {
        sourceContext: { productId: '', videoId: '', inputAssetId: 'asset-frame-1' },
        aiStructuredOutput: {
          scene: '明亮室内化妆台，镜头聚焦产品瓶身',
          person: '年轻女性手持产品，状态自然',
          product: '产品置于画面中心，突出轻薄质地',
          mood: '清新、可信、轻快',
          hook: '底妆卡粉的姐妹先别走',
          audience: '20-35 岁关注通勤妆容的女性',
          direction: '用前后对比突出轻薄服帖',
          reason: '真实上脸对比能快速建立产品信任',
          shots: [{ index: 1, timeRange: '0-3s', visual: '产品与上脸特写', subtitle: '一推就开', voiceover: '底妆卡粉的姐妹先别走。' }],
        },
        aiText: '已生成单帧分析',
      },
      cost: 0.009,
      createdBy: 'user-1',
      createdAt: nowIso,
    },
  ];
}

function mockGenerationTask(id: string): GenerationTask {
    const nowIso = new Date().toISOString();
    return { id, type: 'batch-fission', status: 'queued', progress: 0, productId: '', videoId: '', createdAt: nowIso, updatedAt: nowIso };
  }
function mockAdflowIntelligence(input: AdflowIntelligenceInput): AdflowIntelligence {
  const budget = input.budget ?? 12000;
  const productCode = input.productId.charCodeAt(input.productId.length - 1) % 3;
  const femaleRatio = [72, 68, 64][productCode] ?? 70;
  const weights = productCode === 0 ? [36, 26, 20, 18] : productCode === 1 ? [40, 24, 20, 16] : [32, 28, 22, 18];
  const colors = ['#fe2c55', '#ff8a00', '#2563eb', '#00b853'];
  const labels = ['测评对比', '种草推荐', '场景种草', '达人混剪'];
  return {
    generatedAt: new Date().toISOString(),
    productTitle: '已选商品',
    videoTitle: input.videoId ? '已选素材' : null,
    suggestedDailyBudget: budget,
    suggestedTargetRoi: 2.5,
    audience: {
      primaryAudience: `25-35岁 · ${femaleRatio}% 女性`,
      genderRatio: femaleRatio,
      coreInterests: ['美妆护肤', '国货品牌', '生活方式'],
      activeHours: ['12:00-14:00', '20:00-23:00'],
      basis: ['Mock 默认策略'],
    },
    allocation: weights.map((weight, index) => ({
      label: labels[index],
      percentage: weight,
      amount: Math.round(budget * weight / 100),
      color: colors[index],
      reason: 'Mock 素材效果预估',
    })),
    rationale: ['Mock 模式提供稳定可复现的预算建议'],
  };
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

const productSelectionIndustries = [
  '美妆', '个护', '服饰', '食品', '家居', '家电', '数码', '母婴', '运动户外', '汽车用品',
  '珠宝文玩', '箱包鞋靴', '鲜花园艺', '酒水饮料', '健康保健', '宠物用品', '办公文教', '工业品',
  '生鲜水果', '家装建材',
];
const productSelectionCategories = [
  '面部护肤', '香水彩妆', '洗发护发', '口腔护理', '女装', '男装', '内衣家居', '配饰箱包',
  '粮油调味', '休闲食品', '饮料冲调', '生鲜水果', '家具家居', '厨房用品', '清洁用品', '家用电器',
  '手机通讯', '电脑办公', '运动鞋服', '户外装备',
];
const productSelectionSubcategories = [
  '防晒护理', '面膜护理', '洁面护理', '精华乳液', '底妆彩妆', '口红唇妆', '洗发护发', '身体护理',
  '连衣裙', 'T恤卫衣', '男士外套', '文胸睡衣', '休闲零食', '茶饮咖啡', '粮油米面', '水果生鲜',
  '收纳整理', '锅具餐具', '手机配件', '运动装备',
];
const productSelectionLeaves = [
  '面膜', '精华', '防晒霜', '洁面乳', '乳液面霜', '腮红', '口红', '眼影盘', '洗发水', '护发素',
  '连衣裙', '短袖T恤', '羽绒服', '运动鞋', '坚果炒货', '咖啡', '牛奶', '苹果', '收纳箱', '空气炸锅',
];
function makeSelectionOptions(
  names: string[],
  level: ProductSelectionOption['level'],
  prefix: string,
  parentIds?: readonly (string | undefined)[],
): ProductSelectionOption[] {
  return names.map((name, index) => ({
    id: `${prefix}-${index + 1}`,
    name,
    level,
    ...(parentIds?.[index] ? { parentId: parentIds[index] } : {}),
    count: 20 + index,
  }));
}

// Keep the mock catalog as a real four-level tree so every branch can be tested locally.
const productSelectionCategoryParents = [
  'industry-1', 'industry-1', 'industry-2', 'industry-2', 'industry-3', 'industry-3', 'industry-3', 'industry-12',
  'industry-4', 'industry-4', 'industry-14', 'industry-19', 'industry-5', 'industry-5', 'industry-5', 'industry-6',
  'industry-7', 'industry-17', 'industry-9', 'industry-9',
] as const;
const productSelectionSubcategoryParents = [
  'category-1', 'category-1', 'category-1', 'category-1', 'category-2', 'category-2', 'category-3', 'category-3',
  'category-5', 'category-5', 'category-6', 'category-7', 'category-10', 'category-11', 'category-9', 'category-12',
  'category-13', 'category-14', 'category-17', 'category-20',
] as const;
const productSelectionLeafParents = [
  'subcategory-1', 'subcategory-2', 'subcategory-3', 'subcategory-4', 'subcategory-5', 'subcategory-6', 'subcategory-7', 'subcategory-8',
  'subcategory-9', 'subcategory-10', 'subcategory-11', 'subcategory-12', 'subcategory-13', 'subcategory-14', 'subcategory-15', 'subcategory-16',
  'subcategory-17', 'subcategory-18', 'subcategory-19', 'subcategory-20',
] as const;

function mockProductSelectionCategories(industry?: string, parentId?: string): ProductSelectionCategories {
  const industries = makeSelectionOptions(productSelectionIndustries, 'industry', 'industry');
  const categories = makeSelectionOptions(productSelectionCategories, 'category', 'category', productSelectionCategoryParents);
  const subcategories = makeSelectionOptions(productSelectionSubcategories, 'subcategory', 'subcategory', productSelectionSubcategoryParents);
  const leafCategories = makeSelectionOptions(productSelectionLeaves, 'leaf', 'leaf', productSelectionLeafParents);
  const allOptions = [...industries, ...categories, ...subcategories, ...leafCategories];
  const byId = new Map(allOptions.map((item) => [item.id, item]));
  const resolveId = (value: string | undefined) => allOptions.find((item) => item.id === value || item.name === value)?.id;
  const scopeId = resolveId(parentId) ?? resolveId(industry);

  const isDescendantOf = (itemId: string, ancestorId: string) => {
    let current = byId.get(itemId);
    while (current?.parentId) {
      if (current.parentId === ancestorId) return true;
      current = byId.get(current.parentId);
    }
    return false;
  };
  const inScope = (item: ProductSelectionOption) => !scopeId
    || item.id === scopeId
    || isDescendantOf(item.id, scopeId)
    || isDescendantOf(scopeId, item.id);
  const scoped = (items: ProductSelectionOption[]) => items.filter(inScope);

  return {
    industries: scoped(industries),
    categories: scoped(categories),
    subcategories: scoped(subcategories),
    leafCategories: scoped(leafCategories),
    source: 'mock',
    syncedAt: new Date().toISOString(),
  };
}

export function createMockApi(): MockApi {
  const campaigns = new Map<string, Campaign>();
  const generationTasks = new Map<string, GenerationTask>();
  const selectionSnapshots = new Map<string, ProductSelectionSnapshot>();
  let nextCampaignId = 1;
  let nextGenerationTaskId = 1;
  let nextSelectionSnapshotId = 1;
  const defaultBuyinConfig: BuyinCollectionConfig = { industries: 'all', subcategories: 'all', productsPerTarget: 20, videosPerProduct: 20, creatorLevel: '3', timeRanges: ['3', '4'], sort: '2', refreshList: true };
  const buyinRuns: BuyinCollectionRun[] = [];
  let buyinSchedule: BuyinCollectionSchedule | null = null;

  let currentWorkspaceId = 'ws-1';
  const mockWorkspaces: WorkspaceSummary[] = [
    { id: 'ws-1', name: '龙道数据集团', timezone: 'Asia/Shanghai', role: 'platform_admin' },
    { id: 'ws-2', name: '品牌增长中心', timezone: 'Asia/Shanghai', role: 'brand_operator' },
  ];

  let nextMemberId = 10;
  const mockMembers: WorkspaceMember[] = [
    { id: 'membership-1', workspaceId: 'ws-1', userId: 'user-1', userEmail: 'admin@longdao.local', userDisplayName: '平台管理员', role: 'platform_admin', createdAt: now(-2) },
    { id: 'membership-2', workspaceId: 'ws-1', userId: 'user-2', userEmail: 'operator@longdao.local', userDisplayName: '品牌运营', role: 'brand_operator', createdAt: now(-1) },
    { id: 'membership-3', workspaceId: 'ws-2', userId: 'user-2', userEmail: 'operator@longdao.local', userDisplayName: '品牌运营', role: 'brand_operator', createdAt: now(0) },
  ];
  const mockBrands: BrandSummary[] = [
    { id: '50000000-0000-0000-0000-000000000001', workspaceId: currentWorkspaceId, name: '龙道示范品牌', metadata: { industry: '美妆', source: 'seed' }, createdAt: new Date().toISOString() },
  ];

  const mockBrandAccessGrants: BrandAccessGrantRecord[] = [
    {
      id: 'brand-grant-1',
      grantorWorkspaceId: 'ws-1',
      grantingWorkspaceId: 'ws-1',
      granteeWorkspaceId: 'ws-2',
      brandId: '50000000-0000-0000-0000-000000000001',
      brandName: '龙道美妆旗舰店',
      resourceScope: '',
      actions: ['read', 'write'],
      startsAt: now(-1),
      endsAt: now(30),
      revokedAt: null,
      createdBy: 'user-1',
      createdAt: now(-1),
      updatedAt: now(-1),
    },
  ];
  const reviewVideos = new Map<string, VideoMaterial>(videos.map((video) => [video.id, { ...video, reviewStatus: video.reviewStatus ?? 'approved' }] as const));
  reviewVideos.set('v1', { ...reviewVideos.get('v1')!, reviewStatus: 'pending' });
  reviewVideos.set('v3', { ...reviewVideos.get('v3')!, reviewStatus: 'pending' });
  const reviewCampaigns = new Map<string, CampaignSummary>([
    ['campaign-review-1', { id: 'campaign-review-1', productId: 'p1', videoId: 'v1', status: 'pending_review', budget: 68000 }],
    ['campaign-review-2', { id: 'campaign-review-2', productId: 'p3', videoId: 'v3', status: 'pending_review', budget: 92000 }],
  ]);

  const mockRoles: RbacRole[] = [
    { id: 'role-platform-admin', code: 'platform_admin', name: '平台管理员', scope: 'platform', status: 'active', isSystem: true, createdAt: now(0), updatedAt: now(0) },
    { id: 'role-brand-operator', code: 'brand_operator', name: '品牌运营', scope: 'workspace', status: 'active', isSystem: true, createdAt: now(0), updatedAt: now(0) },
  ];
  const mockRoleBindings: RbacRoleBinding[] = [
    {
      id: 'rb-1',
      workspaceId: 'ws-1',
      membershipId: 'membership-1',
      userId: 'user-1',
      userEmail: 'admin@longdao.local',
      userDisplayName: '平台管理员',
      roleId: 'role-platform-admin',
      roleCode: 'platform_admin',
      roleName: '平台管理员',
      roleScope: 'platform',
      resource: null,
      resourceId: null,
      actions: ['*'],
      expiresAt: null,
      createdAt: now(0),
      updatedAt: now(0),
    },
  ];
  const mockAuditLogs: RbacAuditLog[] = [
    {
      id: 'audit-1',
      workspaceId: 'ws-1',
      actorUserId: 'user-1',
      action: 'rbac.role.create',
      resourceType: 'role',
      resourceId: 'role-brand-operator',
      requestId: null,
      result: 'success',
      details: { source: 'mock' },
      createdAt: now(-1),
    },
    {
      id: 'audit-2',
      workspaceId: 'ws-1',
      actorUserId: 'user-2',
      action: 'rbac.role_binding.create',
      resourceType: 'role_binding',
      resourceId: 'rb-1',
      requestId: null,
      result: 'failure',
      details: { reason: 'permission denied' },
      createdAt: now(-2),
    },
  ];
  let nextRbacBindingId = 10;

  return {
    workspaces: {
      list: (options) => respond(options, () => options?.empty ? [] : mockWorkspaces.map((workspace) => ({ ...workspace }))),
      select: (id, options) => respond(options, () => {
        const workspace = mockWorkspaces.find((item) => item.id === id);
        if (!workspace) throw new Error('Mock workspace not found');
        currentWorkspaceId = id;
        return { ...workspace };
      }),
      listMembers: (id, options) => respond(options, () => options?.empty ? [] : mockMembers.filter((member) => member.workspaceId === id).map((member) => ({ ...member }))),
      addMember: (id, input) => respond(input, () => {
        if (input.role !== 'platform_admin' && mockMembers.some((member) => member.workspaceId === id && member.userEmail === input.email)) {
          throw new Error('The user is already a member of this Workspace.');
        }
        const nowIso = new Date().toISOString();
        const member = {
          id: `membership-${++nextMemberId}`,
          workspaceId: id,
          userId: `user-${nextMemberId}`,
          userEmail: input.email,
          userDisplayName: input.email.split('@')[0] || input.email,
          role: input.role,
          createdAt: nowIso,
        };
        mockMembers.push(member);
        return { ...member };
      }),
      updateMember: (id, membershipId, input) => respond(input, () => {
        const member = mockMembers.find((item) => item.id === membershipId && item.workspaceId === id);
        if (!member) throw new Error('Mock workspace member not found');
        member.role = input.role;
        return { ...member };
      }),
      removeMember: (id, membershipId, options) => respond(options, () => {
        const index = mockMembers.findIndex((item) => item.id === membershipId && item.workspaceId === id);
        if (index < 0) throw new Error('Mock workspace member not found');
        mockMembers.splice(index, 1);
        return { deleted: true, id: membershipId };
      }),
    },
    brands: {
      list: (options) => respond(options, () => options?.empty ? [] : mockBrands.map((brand) => ({ ...brand }))),
      create: (input) => respond(input, () => {
        if (!input.name?.trim()) throw new Error('Mock brand name is required');
        if (mockBrands.some((brand) => brand.name === input.name.trim())) throw new Error('Mock brand already exists');
        const brand: BrandSummary = {
          id: `brand-${Date.now()}`,
          workspaceId: currentWorkspaceId,
          name: input.name.trim(),
          metadata: { ...(input.metadata ?? {}), source: 'mock' },
          createdAt: new Date().toISOString(),
        };
        mockBrands.push(brand);
        return { ...brand };
      }),
    },
    brandAccessGrants: {
      list: (input) => respond(input, () => {
        if (input?.empty) return { items: [], total: 0, pageInfo: { page: 1, pageSize: 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false } };
        const filtered = mockBrandAccessGrants.filter((grant) =>
          (!input?.brandId || grant.brandId === input.brandId) &&
          (!input?.activeOnly || grant.revokedAt === null),
        );
        const page = Math.max(1, input?.page ?? 1);
        const pageSize = Math.max(1, input?.pageSize ?? 20);
        const total = filtered.length;
        const totalPages = Math.ceil(total / pageSize);
        const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((grant) => ({ ...grant }));
        return { items, total, pageInfo: { page, pageSize, totalPages, hasNextPage: page < totalPages, hasPreviousPage: page > 1 } };
      }),
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const grant = {
          id: `brand-grant-${Date.now()}`,
          grantorWorkspaceId: 'ws-1',
          grantingWorkspaceId: 'ws-1',
          granteeWorkspaceId: input.granteeWorkspaceId,
          brandId: input.brandId,
          brandName: '品牌授权对象',
          resourceScope: input.resource && input.resourceId ? `${input.resource}:${input.resourceId}` : '',
          actions: input.actions,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          revokedAt: null,
          createdBy: 'user-1',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        mockBrandAccessGrants.unshift(grant);
        return { ...grant };
      }),
      revoke: (id, options) => respond(options, () => {
        const grant = mockBrandAccessGrants.find((item) => item.id === id);
        if (!grant) throw new Error('Mock brand access grant not found');
        grant.revokedAt = new Date().toISOString();
        grant.updatedAt = grant.revokedAt;
        return { ...grant };
      }),
    },
    products: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        return [...top20Products].filter((product) =>
          matchesCategoryPath(product, filters.categoryPath) &&
          (!keyword || product.name.toLocaleLowerCase().includes(keyword)) &&
          (!filters.priceRange || filters.priceRange === '全部GMV' || (filters.priceRange === '0-50K' ? (product.gmv ?? 0) < 50000 : filters.priceRange === '50-200K' ? (product.gmv ?? 0) >= 50000 && (product.gmv ?? 0) < 200000 : filters.priceRange === '200-500K' ? (product.gmv ?? 0) >= 200000 && (product.gmv ?? 0) <= 500000 : (product.gmv ?? 0) > 500000)),
        ).sort((left, right) => filters.leaderboard === 'settlement' ? (right.settlement ?? 0) - (left.settlement ?? 0) : filters.leaderboard === 'gmv' ? (right.gmv ?? 0) - (left.gmv ?? 0) : filters.leaderboard === 'sales' ? (right.sales ?? 0) - (left.sales ?? 0) : filters.leaderboard === 'growth' ? (right.growth ?? 0) - (left.growth ?? 0) : (right.score ?? (right.gmv ?? 0) * (right.conversionRate ?? 0)) - (left.score ?? (left.gmv ?? 0) * (left.conversionRate ?? 0)));
      }),
    },
    productSelection: {
      categories: (input) => respond(input, () => mockProductSelectionCategories(input?.industry, input?.parentId)),
      list: (input) => respond(input, () => {
        const page = Math.max(1, input.page ?? 1);
        const pageSize = Math.max(1, input.pageSize ?? 20);
        if (input.empty) return { items: [], total: 0, page, pageSize, totalPages: 0, hasNextPage: false, hasPreviousPage: page > 1, source: 'mock' };
        const keyword = input.keyword.trim().toLocaleLowerCase();
        let filtered = [...top20Products].filter((product) =>
          matchesCategoryPath(product, input.categoryPath) &&
          (!keyword || product.name.toLocaleLowerCase().includes(keyword)) &&
          (!input.priceRange || input.priceRange === '全部GMV' || (input.priceRange === '0-50K' ? (product.gmv ?? 0) < 50000 : input.priceRange === '50-200K' ? (product.gmv ?? 0) >= 50000 && (product.gmv ?? 0) < 200000 : input.priceRange === '200-500K' ? (product.gmv ?? 0) >= 200000 && (product.gmv ?? 0) <= 500000 : (product.gmv ?? 0) > 500000)),
        );
        let fallback = false;
        let fallbackReason: string | undefined;
        if (!filtered.length && !keyword && input.categoryPath.length) {
          filtered = [...top20Products];
          fallback = true;
          fallbackReason = '当前精确类目暂无数据，已展示同类推荐';
        }
        filtered.sort((left, right) => input.leaderboard === 'settlement' ? (right.settlement ?? 0) - (left.settlement ?? 0) : input.leaderboard === 'gmv' ? (right.gmv ?? 0) - (left.gmv ?? 0) : input.leaderboard === 'sales' ? (right.sales ?? 0) - (left.sales ?? 0) : input.leaderboard === 'growth' ? (right.growth ?? 0) - (left.growth ?? 0) : (right.score ?? (right.gmv ?? 0) * (right.conversionRate ?? 0)) - (left.score ?? (left.gmv ?? 0) * (left.conversionRate ?? 0)));
        const total = filtered.length;
        const items = filtered.slice((page - 1) * pageSize, page * pageSize);
        const totalPages = Math.ceil(total / pageSize);
        return { items, total, page, pageSize, totalPages, hasNextPage: page < totalPages, hasPreviousPage: page > 1, source: 'mock', fallback, fallbackReason, syncedAt: new Date().toISOString() };
      }),
    },
    buyinCollections: {
      categories: (options) => respond(options, () => [
        { id: '1000003282', name: '服装', industryId: '4', industryName: '服装' },
        { id: '1000005069', name: '居家日用', industryId: '7', industryName: '家居日用' },
        { id: '1000000724', name: '休闲食品', industryId: '13', industryName: '食品饮料' },
      ]),
      cancel: (runId, options) => respond(options, () => {
        const run = buyinRuns.find((item) => item.id === runId);
        if (!run || run.status !== 'paused') throw new Error('请先暂停任务');
        run.status = 'cancelled';
        run.finishedAt = new Date().toISOString();
        return run;
      }),
      status: (options) => respond(options, () => ({
        enabled: true,
        canManage: true,
        latestRun: buyinRuns[0] ?? null,
        schedule: buyinSchedule,
        progress: {
          completedCount: Number(buyinRuns[0]?.importSummary?.committedProducts ?? 0),
          totalCount: buyinRuns[0] ? buyinRuns[0].config.productsPerTarget * (buyinRuns[0].config.deliveryMode === 'per-ranking-product-v2' ? buyinRuns[0].config.timeRanges.length : 1) : 0,
          nextStart: Number(buyinRuns[0]?.importSummary?.committedProducts ?? 0) + 1,
          nextEnd: Number(buyinRuns[0]?.importSummary?.committedProducts ?? 0) + 1,
        },
      })),
      runs: (options) => respond(options, () => [...buyinRuns]),
      start: (input) => respond(input, () => {
        const now = new Date().toISOString();
        if (!input?.config?.subcategories || input.config.subcategories === 'all' || !input.config.industries || input.config.industries.includes(',')) throw new Error('请选择一个规定的二级类目');
        const config = { ...defaultBuyinConfig, ...input.config, deliveryMode: 'per-ranking-product-v2' as const };
        const committedProducts = config.productsPerTarget * config.timeRanges.length;
        const run: BuyinCollectionRun = {
          id: `buyin-run-${Date.now()}`,
          workspaceId: currentWorkspaceId,
          requestedBy: 'user-1',
          triggerSource: 'manual',
          sourceMode: 'browser_legacy',
          connectionId: null,
          authorizationSubjectId: null,
          status: 'succeeded',
          config,
          exitCode: 0,
          importSummary: { committedProducts, committedVideos: committedProducts * config.videosPerProduct },
          errorMessage: null,
          startedAt: now,
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        };
        buyinRuns.unshift(run);
        return run;
      }),
      pause: (runId, options) => respond(options, () => {
        const index = buyinRuns.findIndex((run) => run.id === runId);
        const run = buyinRuns[index];
        if (!run || !['queued', 'running'].includes(run.status)) throw new Error('采集任务当前不可暂停');
        const paused = { ...run, status: 'paused' as const, finishedAt: null, updatedAt: new Date().toISOString() };
        buyinRuns[index] = paused;
        return paused;
      }),
      resume: (runId, options) => respond(options, () => {
        const index = buyinRuns.findIndex((run) => run.id === runId);
        const run = buyinRuns[index];
        if (!run || run.status !== 'paused' || !run.config.deliveryMode) throw new Error('采集任务当前不可继续');
        const resumed = { ...run, status: 'queued' as const, errorMessage: null, finishedAt: null, updatedAt: new Date().toISOString() };
        buyinRuns[index] = resumed;
        return resumed;
      }),
      saveSchedule: (input) => respond(input, () => {
        const now = new Date().toISOString();
        buyinSchedule = {
          workspaceId: currentWorkspaceId,
          enabled: input.enabled,
          dailyHour: input.dailyHour ?? 7,
          config: { ...defaultBuyinConfig, ...(input.config ?? {}) },
          nextRunAt: input.enabled ? new Date(Date.now() + 24 * 60 * 60_000).toISOString() : null,
          updatedAt: now,
        };
        return buyinSchedule;
      }),
    },
    videos: {
      getFissionSource: async (videoId, selectedProductIds) => {
        const material = videos.find((video) => video.id === videoId);
        if (!material) throw new Error('所选源素材已不存在，请重新选择视频');
        return { material, productId: selectedProductIds.includes(material.productId) ? material.productId : undefined };
      },
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        const filtered = videos.filter((video) =>
          (!filters.reviewStatus || video.reviewStatus === filters.reviewStatus) &&
          (!filters.productIds || filters.productIds.length === 0 || filters.productIds.includes(video.productId)) &&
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
    selectionSnapshots: {
      list: (options) => respond(options, () => options?.empty ? [] : [...selectionSnapshots.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      create: (input) => respond(input, () => {
        if (input.empty) throw new Error('Mock API request failed');
        const id = `selection-snapshot-${nextSelectionSnapshotId++}`;
        const snapshot: ProductSelectionSnapshot = {
          id,
          workspaceId: currentWorkspaceId,
          name: input.name ?? null,
          productIds: input.productIds,
          filters: input.filters ?? {},
          sourcePeriod: input.sourcePeriod ?? null,
          createdBy: 'user-1',
          createdAt: new Date().toISOString(),
        };
        selectionSnapshots.set(id, snapshot);
        return snapshot;
      }),
    },
    content: {
      generate: (input) => respond(input, () => {
        if (input.empty) return [];
        return Array.from({ length: Number.isSafeInteger(input.count) ? Math.max(0, input.count) : 0 }, (_, index): FissionAsset => ({
          id: `fission-${input.productId}-${input.videoId}-${index + 1}`,
          productId: input.productId,
          videoId: input.videoId,
          version: 1,
          title: `裂变视频 ${index + 1}`,
        }));
      }),
    },
    campaigns: {
      update: (id, input) => respond(input, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const updated: Campaign = {
          ...campaign,
          accountId: input.accountId ?? campaign.accountId,
          productId: input.productId ?? campaign.productId,
          videoId: input.videoId ?? campaign.videoId,
          dailyBudget: input.dailyBudget ?? campaign.dailyBudget,
          start: input.start ?? campaign.start,
          end: input.end ?? campaign.end,
          targetRoi: input.targetRoi ?? campaign.targetRoi,
          rules: input.rules ?? campaign.rules,
        };
        campaigns.set(id, updated);
        return updated;
      }),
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
          rules: input.rules,
          status: 'draft',
          spend: 0,
          views: 0,
          conversion: 0,
          roi: 0,
        };
        campaigns.set(campaign.id, campaign);
        return campaign;
      }),
      intelligence: (input) => respond(input, () => mockAdflowIntelligence(input)),
      submit: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const submitted: Campaign = { ...campaign, status: 'ready' };
        campaigns.set(id, submitted);
        return submitted;
      }),
        withdraw: (id, options) => respond(options, () => {
          const campaign = campaigns.get(id);
          if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
          const withdrawn: Campaign = { ...campaign, status: 'draft' };
          campaigns.set(id, withdrawn);
          return withdrawn;
        }),
      pause: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const paused: Campaign = { ...campaign, status: 'paused' };
        campaigns.set(id, paused);
        return paused;
      }),
      resume: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const resumed: Campaign = { ...campaign, status: 'running', spend: Math.round(campaign.dailyBudget * 0.18), views: 286000, conversion: 2.8, roi: 3.2 };
        campaigns.set(id, resumed);
        return resumed;
      }),
      launch: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const launched: Campaign = { ...campaign, status: 'running', spend: Math.round(campaign.dailyBudget * 0.18), views: 286000, conversion: 2.8, roi: 3.2 };
        campaigns.set(id, launched);
        return launched;
      }),
      metrics: (id, options) => respond(options, () => {
        if (!campaigns.get(id)) throw new Error('Mock campaign not found: ' + id);
        return {
          items: options?.empty ? [] : [{
            id: `metric-${id}`,
            campaignId: id,
            periodStart: new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10),
            periodEnd: new Date().toISOString().slice(0, 10),
            metrics: { impressions: 331000, clicks: 4300, orders: 210, gmv: 125000, spend: 21000, conversionRate: 0.0488 },
            source: 'mock-douyin',
            status: 'realtime',
            capturedAt: new Date().toISOString(),
          }],
          total: options?.empty ? 0 : 1,
          pageInfo: { page: 1, pageSize: 20, totalPages: options?.empty ? 0 : 1, hasNextPage: false, hasPreviousPage: false },
        };
      }),
      sync: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const synced: Campaign = { ...campaign, status: 'running', spend: Math.round(campaign.dailyBudget * 0.22), views: 331000, conversion: 3.1, roi: Number(((campaign.targetRoi || 2.5) * 0.92).toFixed(2)) };
        campaigns.set(id, synced);
        return synced;
      }),
      updateRules: (id, rules) => respond(rules, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const updated: Campaign = { ...campaign, rules: { stopLoss: campaign.rules?.stopLoss ?? true, autoScale: campaign.rules?.autoScale ?? false, ...rules } };
        campaigns.set(id, updated);
        return updated;
      }),
      list: (options) => respond(options, () => [...campaigns.values()].map((item) => ({
        id: item.id,
        productId: item.productId,
        videoId: item.videoId,
        status: item.status,
        budget: item.dailyBudget,
        spend: item.spend,
        gmv: item.roi * item.spend || undefined,
        roi: item.roi,
        targetRoi: item.targetRoi,
        startAt: item.start,
        endAt: item.end,
        accountId: item.accountId,
        syncStatus: null,
        views: item.views,
        clicks: item.conversion,
        conversion: item.conversion,
        rules: item.rules ?? null,
        ruleDecision: null,
      }))),
      orders: (id, options) => respond(options, () => options?.empty ? [] : mockOrders.filter((order) => order.campaignId === id)),
      attributions: (id, options) => respond(options, () => options?.empty ? [] : mockAttributions.filter((item) => item.campaignId === id)),
    },
    assets: {
      uploadVideo: async () => { throw new Error('演示模式不支持真实文件上传，请连接服务端'); },
      list: (options) => respond(options, () => options?.empty ? [] : mockAssets.map((asset) => ({ ...asset }))),
      uploadUrl: (input) => respond(undefined, () => ({
        uploadUrl: 'https://mock-upload.longdao.test/put?key=' + encodeURIComponent(input.objectKey),
        expiresInSeconds: 3600,
        objectKey: input.objectKey,
        method: 'PUT',
      })),
      updateStatus: (id, input) => respond(undefined, () => {
        const asset = mockAssets.find((item) => item.id === id);
        if (!asset) throw new Error('Mock asset not found');
        asset.status = input.status === 'ready' ? 'ready' : input.status === 'processing' ? 'processing' : 'failed';
        return { ...asset };
      }),
    },
    generationTasks: {
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const id = `task-${nextGenerationTaskId++}`;
        const task: GenerationTask = { id, type: input.type, status: 'queued', progress: 0, productId: input.productId ?? '', videoId: input.videoId ?? '', inputAssetId: input.inputAssetId, parameters: input.parameters, provider: input.provider, model: input.model, promptVersion: input.promptVersion, createdAt: nowIso, updatedAt: nowIso };
        generationTasks.set(id, task);
        return task;
      }),
      list: (input) => respond(input, () => {
        if (input?.empty) return [];
        if (!generationTasks.has('task-1')) generationTasks.set('task-1', mockGenerationTask('task-1'));
        let items = Array.from(generationTasks.values());
        if (input?.status) items = items.filter((item) => item.status === input.status);
        if (input?.type) items = items.filter((item) => item.type === input.type);
        const page = Math.max(1, input?.page ?? 1);
        const pageSize = Math.max(1, input?.pageSize ?? 20);
        return items.slice((page - 1) * pageSize, page * pageSize);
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
      versions: (id, options) => respond(options, () => options?.empty ? [] : mockGenerationVersions(id)),
      createVersion: (id, input) => respond(undefined, () => {
        const existing = mockGenerationVersions(id);
        const version: GenerationVersion = {
          id: `${id}-version-manual-${Date.now()}`,
          taskId: id,
          version: (existing[0]?.version ?? 0) + 1,
          origin: 'manual-edit',
          provider: input.provider,
          model: input.model,
          promptVersion: input.promptVersion,
          inputAssetIds: input.inputAssetIds ?? [],
          outputAssetIds: input.outputAssetIds ?? [],
          parameters: input.parameters,
          cost: input.cost,
          createdBy: 'user-1',
          createdAt: new Date().toISOString(),
        };
        return version;
      }),
    },
    aiModels: {
      list: (options) => respond(options, () => (options?.empty ? [] : mockAiModels.map((item) => ({ ...item })))),
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const config: AiModelConfig = {
          id: `ai-model-${Date.now()}`,
          workspaceId: 'ws-1',
          name: input.name,
          provider: 'openai-compatible',
          baseUrl: input.baseUrl,
          hasApiKey: Boolean(input.apiKey),
          apiKeyMasked: input.apiKey ? '****' : '',
          model: input.model ?? null,
          enabled: input.enabled ?? true,
          isDefault: input.isDefault ?? false,
          createdBy: 'user-1',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        if (config.isDefault) {
          mockAiModels.forEach((item) => { item.isDefault = false; });
        }
        mockAiModels.unshift(config);
        return config;
      }),
      update: (id, input) => respond(input, () => {
        const index = mockAiModels.findIndex((item) => item.id === id);
        if (index < 0) throw new Error('Mock AI model config not found');
        const current = mockAiModels[index];
        const updated: AiModelConfig = {
          ...current,
          name: input.name ?? current.name,
          baseUrl: input.baseUrl ?? current.baseUrl,
          hasApiKey: input.apiKey !== undefined ? Boolean(input.apiKey) : current.hasApiKey,
          apiKeyMasked: input.apiKey !== undefined && input.apiKey ? '****' : current.apiKeyMasked,
          model: input.model !== undefined ? input.model : current.model,
          enabled: input.enabled ?? current.enabled,
          isDefault: input.isDefault ?? current.isDefault,
          updatedAt: new Date().toISOString(),
        };
        if (updated.isDefault) {
          mockAiModels.forEach((item) => { item.isDefault = false; });
        }
        mockAiModels[index] = updated;
        return updated;
      }),
      remove: (id, options) => respond(options, () => {
        const index = mockAiModels.findIndex((item) => item.id === id);
        if (index >= 0) mockAiModels.splice(index, 1);
        return { deleted: true, id };
      }),
      testConnection: (id, options) => respond(options, () => {
        const config = mockAiModels.find((item) => item.id === id);
        if (!config) throw new Error('Mock AI model config not found');
        const models = ['gpt-4o-mini', 'gpt-4o', 'deepseek-chat', 'moonshot-v1-8k'];
        return {
          provider: 'openai-compatible',
          durationMs: 128,
          model: config.model,
          modelAvailable: config.model ? models.includes(config.model) : null,
          modelCount: models.length,
        };
      }),
      testModels: (input) => respond(input, () => ({
        provider: 'openai-compatible',
        models: [
          { id: 'gpt-4o-mini', ownedBy: 'openai', created: null },
          { id: 'gpt-4o', ownedBy: 'openai', created: null },
          { id: 'deepseek-chat', ownedBy: 'deepseek', created: null },
          { id: 'moonshot-v1-8k', ownedBy: 'moonshot', created: null },
        ],
      })),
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
        result: (id, options) => respond(options, () => mockMetricViewResult(id)),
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
      get: (id, options) => respond(options, () => {
        const item = mockWorkflows.find((workflow) => workflow.id === id);
        if (!item) throw new Error('Mock workflow not found');
        return item;
      }),
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const workflowId = "workflow-" + Date.now() + "-" + Math.random().toString(16).slice(2);
        const workflow: Workflow & { steps?: WorkflowStepRecord[] } = {
          id: workflowId,
          workspaceId: currentWorkspaceId,
          type: input.type,
          status: 'draft',
          currentStepId: undefined,
          productId: input.productId ?? null,
          videoId: input.videoId ?? null,
          campaignId: input.campaignId ?? null,
          createdBy: "user-1",
          createdAt: nowIso,
          updatedAt: nowIso,
          steps: input.steps.map((step, index): WorkflowStepRecord => ({
            id: "wf-step-" + workflowId + "-" + index,
            workflowId,
            stepOrder: index + 1,
            stepType: step.stepType,
            status: 'pending',
            inputRefs: step.inputRefs ?? {},
            outputRefs: step.outputRefs ?? {},
            errorCode: null,
            errorMessage: null,
            startedAt: null,
            completedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          })),
        };
        workflow.currentStepId = workflow.steps?.[0]?.id ?? undefined;
        mockWorkflows.unshift(workflow);
        return cloneWorkflow(workflow);
      }),
      start: (id, options) => respond(options, () => updateMockWorkflow(id, (workflow) => {
        workflow.status = 'running';
        const first = workflow.steps?.find((step) => step.status === 'pending');
        workflow.currentStepId = first?.id ?? workflow.currentStepId;
        if (first) first.status = 'running';
        return workflow;
      })),
      completeStep: (id, input) => respond(input, () => updateMockWorkflowStep(id, (workflow, step) => {
        step.status = 'succeeded';
        step.outputRefs = input.outputRefs ?? {};
        advanceMockWorkflow(workflow, step);
        return workflow;
      })),
      failStep: (id, input) => respond(input, () => updateMockWorkflowStep(id, (workflow, step) => {
        step.status = 'failed';
        step.errorCode = input.errorCode;
        step.errorMessage = input.errorMessage ?? null;
        workflow.status = 'failed';
        return workflow;
      })),
      skipStep: (id, options) => respond(options, () => updateMockWorkflowStep(id, (workflow, step) => {
        step.status = 'skipped';
        advanceMockWorkflow(workflow, step);
        return workflow;
      })),
    },
    reviews: {
      summary: (options) => respond(options, () => {
        if (options?.empty) return { categories: [], total: 0, generatedAt: new Date().toISOString() };
        const pendingCampaign = Array.from(reviewCampaigns.values()).filter((item) => item.status === 'pending_review').length;
        const categories = [
          { type: 'campaign' as const, count: pendingCampaign },
        ];
        return { categories, total: pendingCampaign, generatedAt: new Date().toISOString() };
      }),
      listVideos: (options) => respond(options, () => []),
      approveVideo: (id, options) => respond(options, () => {
        const current = reviewVideos.get(id);
        if (!current) throw new Error('Mock video material not found');
        const updated = { ...current, reviewStatus: 'approved' as const };
        reviewVideos.set(id, updated);
        return updated;
      }),
      rejectVideo: (id, reason, options) => respond(options, () => {
        const current = reviewVideos.get(id);
        if (!current) throw new Error('Mock video material not found');
        const updated = { ...current, reviewStatus: 'rejected' as const };
        reviewVideos.set(id, updated);
        return updated;
      }),
      listCampaigns: (options) => respond(options, () => options?.empty ? [] : Array.from(reviewCampaigns.values()).filter((item) => item.status === 'pending_review')),
      approveCampaign: (id, options) => respond(options, () => {
        const current = reviewCampaigns.get(id);
        if (!current) throw new Error('Mock campaign not found');
        const updated = { ...current, status: 'approved' };
        reviewCampaigns.set(id, updated);
        return updated;
      }),
      rejectCampaign: (id, reason, options) => respond(options, () => {
        const current = reviewCampaigns.get(id);
        if (!current) throw new Error('Mock campaign not found');
        const updated = { ...current, status: 'rejected' };
        reviewCampaigns.set(id, updated);
        return updated;
      }),
      listGenerations: (options) => respond(options, () => options?.empty ? [] : Array.from(generationTasks.values()).filter((item) => item.status === 'queued' || item.status === 'running' || item.status === 'failed')),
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
      syncOrders: (id, options) => respond(options, () => ({
        connectionId: id,
        platformCode: 'douyin',
        cursor: 'mock-order-cursor',
        hasMore: false,
        result: { received: 3, imported: 3, updated: 0, skipped: 0, attributed: 2, unAttributed: 1, refunds: 1 },
      })),
      syncStatus: (id, options) => respond(options, () => ({
        id, status: 'idle', lastSyncAt: null, lastError: null,
      })),
    },

    adAccounts: {
      list: (input) => respond(input, () => {
        const page = input?.page ?? 1;
        const pageSize = input?.pageSize ?? 20;
        let filtered = mockAdAccounts.slice();
        if (input?.platform) filtered = filtered.filter((item) => item.platform === input.platform);
        if (input?.status) filtered = filtered.filter((item) => item.status === input.status);
        if (input?.empty) {
          return { items: [], total: 0, pageInfo: { page, pageSize, totalPages: 0, hasNextPage: false, hasPreviousPage: false } };
        }
        const total = filtered.length;
        const totalPages = Math.ceil(total / pageSize);
        const start = (page - 1) * pageSize;
        return {
          items: filtered.slice(start, start + pageSize).map((item) => ({ ...item })),
          total,
          pageInfo: { page, pageSize, totalPages, hasNextPage: page < totalPages, hasPreviousPage: page > 1 },
        };
      }),
      create: (input) => respond(input, () => {
        const nowIso = new Date().toISOString();
        const item = {
          id: 'ad-account-' + Date.now(),
          workspaceId: 'ws-1',
          platform: input.platform,
          externalAccountId: input.externalAccountId,
          displayName: input.displayName,
          status: 'active' as const,
          metadata: input.metadata ?? {},
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        mockAdAccounts.push(item);
        return { ...item };
      }),
      get: (id, options) => respond(options, () => {
        const item = mockAdAccounts.find((account) => account.id === id);
        if (!item) throw new Error('Mock ad account not found');
        return { ...item };
      }),
      update: (id, input) => respond(input, () => {
        const index = mockAdAccounts.findIndex((account) => account.id === id);
        if (index < 0) throw new Error('Mock ad account not found');
        const current = mockAdAccounts[index];
        const updated = {
          ...current,
          status: input.status ?? current.status,
          displayName: input.displayName ?? current.displayName,
          metadata: input.metadata ?? current.metadata,
          updatedAt: new Date().toISOString(),
        };
        mockAdAccounts[index] = updated;
        return { ...updated };
      }),
    },
    rbac: {
      roles: {
        list: (options) => respond(options, () => options?.empty ? [] : mockRoles.map((role) => ({ ...role }))),
        create: (input) => respond(input, () => {
          if (input.code.trim().toLowerCase() === 'creator') throw new Error('ROLE_RETIRED');
          const nowIso = new Date().toISOString();
          const role: RbacRole = {
            id: `role-${Date.now()}`,
            code: input.code,
            name: input.name,
            scope: input.scope ?? 'workspace',
            status: input.status ?? 'active',
            isSystem: input.isSystem ?? false,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          mockRoles.push(role);
          return { ...role };
        }),
      },
      roleBindings: {
        list: (options) => respond(options, () => options?.empty ? [] : mockRoleBindings.map((binding) => ({ ...binding }))),
        create: (input) => respond(input, () => {
          const role = mockRoles.find((item) => item.id === input.roleId);
          const nowIso = new Date().toISOString();
          const binding: RbacRoleBinding = {
            id: `rb-${nextRbacBindingId++}`,
            workspaceId: input.workspaceId,
            membershipId: input.membershipId,
            userId: '',
            userEmail: '',
            userDisplayName: '',
            roleId: input.roleId,
            roleCode: role?.code ?? '',
            roleName: role?.name ?? '',
            roleScope: role?.scope ?? 'workspace',
            resource: input.resource ?? null,
            resourceId: input.resourceId ?? null,
            actions: input.actions ?? [],
            expiresAt: input.expiresAt ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          mockRoleBindings.push(binding);
          return { ...binding };
        }),
      },
      auditLogs: {
        list: (input) => respond(input, () => {
          const page = input?.page ?? 1;
          const pageSize = input?.pageSize ?? 20;
          const safePage = Math.max(1, page);
          const safePageSize = Math.max(1, pageSize);
          if (input?.empty) {
            return {
              items: [],
              total: 0,
              pageInfo: { page: safePage, pageSize: safePageSize, totalPages: 0, hasNextPage: false, hasPreviousPage: false },
            };
          }
          const filtered = mockAuditLogs.filter((item) =>
            (!input?.action || item.action === input.action) &&
            (!input?.resourceType || item.resourceType === input.resourceType) &&
            (!input?.actorUserId || item.actorUserId === input.actorUserId || item.actorUserId === null),
          );
          const total = filtered.length;
          const totalPages = Math.ceil(total / safePageSize);
          const start = (safePage - 1) * safePageSize;
          const items = filtered.slice(start, start + safePageSize).map((item) => ({ ...item }));
          return {
            items,
            total,
            pageInfo: {
              page: safePage,
              pageSize: safePageSize,
              totalPages,
              hasNextPage: safePage < totalPages,
              hasPreviousPage: safePage > 1,
            },
          };
        }),
      },
    },
  };
}

export const mockApi = createMockApi();

