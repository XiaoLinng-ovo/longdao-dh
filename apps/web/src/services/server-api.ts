import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  CampaignRules,
  CampaignRuleDecision,
  CampaignSummary,
  CampaignMetricListInput,
  CampaignMetricSummary,
  DashboardSnapshot,
  GenerationTask,
  GenerationVersion,
  GenerationTaskListInput,
  GenerationTaskCreateInput,
  GenerationVersionCreateInput,
  PlatformAsset,
  PlatformAssetUploadUrl,
  PlatformConnection,
  PlatformConnectionCreateInput,
  PlatformConnectionListInput,
  PlatformConnectionSyncMaterialsResult,
  PlatformConnectionOrderSyncResult,
  PlatformConnectionSyncStatus,
  CampaignPerformanceReport,
  AnalyticsView,
  AnalyticsViewCreateInput,
  AnalyticsViewListInput,
  AnalyticsViewUpdateInput,
  MetricAggregationResult,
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
  AiModelTestModelsInput,
  AiModelTestModelsResult,
  AiCostReport,
  ReviewSummary,
  FissionAsset,
  FissionInput,
  Product,
  ProductFilters,
  ProductSelectionCategories,
  ProductSelectionFilterOptions,
  ProductSelectionPage,
  ProductSelectionQuery,
  ProductSelectionOption,
  VideoFilters,
  VideoMaterial,
  WorkspaceSummary,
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
  ProductSelectionSnapshot,
  AdAccount,
  AdAccountCreateInput,
  AdAccountUpdateInput,
  AdAccountListInput,
  AdflowIntelligence,
  AdflowIntelligenceInput,
} from '../features/workspace/types';
import type {
  Budget,
  Category,
  Channel,
  Creator,
  Order,
  AttributionRecord,
  Workflow,
  PaginatedResult,
} from '@longdao/contracts';
import type { MockApi, MockRequestOptions } from './mock-api';
import { apiBaseUrl, productSelectionSourceOverride } from './api-config';

type ServerApi = Omit<MockApi, 'productSelection'> & {
  productSelection: MockApi['productSelection'] & {
    filterOptions(input?: MockRequestOptions & { industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions>;
  };
};

type ApiEnvelope<T> = { data: T; error: null | { code?: string; message?: string; details?: unknown }; requestId?: string };

export class ServerApiError extends Error {
  constructor(message: string, public readonly code?: string, public readonly status?: number) {
    super(message);
    this.name = 'ServerApiError';
  }
}

export interface ServerApiOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  getWorkspaceId?: () => string | null | undefined;
}

type ServerProduct = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  title: string;
  categoryPath: string[];
  metadata: Record<string, unknown>;
  metrics?: Record<string, unknown> | null;
  status: string;
  createdAt: string;
  updatedAt: string;
};

type ServerProductSelectionRecord = {
  id: string;
  title?: string;
  name?: string;
  workspaceId?: string;
  categoryPath?: string[];
  categoryIds?: string[];
  industry?: string;
  tags?: string[];
  imageUrl?: string | null;
  source?: string;
  rank?: number | string | null;
  metadata?: Record<string, unknown> | null;
  metrics?: Record<string, unknown> | null;
  price?: number | string | null;
  gmv?: number | string | null;
  sales?: number | string | null;
  commissionRate?: number | string | null;
  settlement?: number | string | null;
  conversionRate?: number | string | null;
  growth?: number | string | null;
  score?: number | string | null;
};

 type ServerProductSelectionResponse = {
  items?: ServerProductSelectionRecord[];
  total?: number;
  page?: number;
  pageSize?: number;
  pageInfo?: { page?: number; pageSize?: number; totalPages?: number; hasNextPage?: boolean; hasPreviousPage?: boolean };
  source?: string;
  fallback?: boolean;
  fallbackReason?: string;
  syncedAt?: string;
};

type ServerProductSelectionCategoryOption = {
  // categories/filter-options 当前接口使用 value/label；兼容历史 id/name 返回。
  id?: string;
  value?: string;
  name?: string;
  label?: string;
  level?: string;
  parentId?: string | null;
  count?: number;
  productCount?: number;
};

type ServerProductSelectionCategories = {
  industries?: ServerProductSelectionCategoryOption[];
  categories?: ServerProductSelectionCategoryOption[];
  subcategories?: ServerProductSelectionCategoryOption[];
  leafCategories?: ServerProductSelectionCategoryOption[];
  source?: string;
  syncedAt?: string;
};

type ServerProductSelectionFilterOptions = ServerProductSelectionCategories & {
  periods?: ServerProductSelectionCategoryOption[];
  leaderboards?: ServerProductSelectionCategoryOption[];
  gmvRanges?: ServerProductSelectionCategoryOption[];
};
type ServerVideoMaterial = {
  id: string;
  workspaceId: string;
  productId: string | null;
  assetId: string;
  title: string;
  creatorName: string | null;
  platform: string | null;
  views: number | string;
  conversionRate: number | string;
  durationSeconds: number | string;
  reviewStatus: string;
  score?: number | string | null;
  copyrightStatus?: 'safe' | 'review' | 'risk' | 'unknown' | string | null;
  copyrightHint?: string | null;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
};

type ServerCampaignStatus = 'draft' | 'pending_review' | 'approved' | 'active' | 'paused' | 'completed' | 'failed' | 'rejected';

type CampaignWireStatus = Campaign['status'] | 'pending_review';

type ServerCampaign = {
  id: string;
  workspaceId: string;
  name: string;
  status: ServerCampaignStatus;
  dailyBudget: number | string;
  totalBudget: number | string | null;
  targetRoi: number | string | null;
  startAt: string | null;
  endAt: string | null;
  spend: number | string;
  gmv: number | string;
  productId: string;
  videoId: string | null;
  adAccountId: string | null;
  syncStatus?: string | null;
  createdBy: string;
  rejectReason: string | null;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
};

type ServerAsset = {
  id: string;
  workspaceId: string;
  assetType: string;
  mimeType: string;
  byteSize: number | string;
  durationSeconds: number | string | null;
  status: string;
  sourceAssetId: string | null;
};

type ServerGenerationVersion = {
  id: string;
  taskId: string;
  version: number | string;
  origin?: string | null;
  provider?: string | null;
  model?: string | null;
  promptVersion?: string | null;
  inputAssetIds?: string[] | null;
  outputAssetIds?: string[] | null;
  parameters?: unknown;
  cost?: number | string | null;
  createdBy?: string | null;
  createdAt: string;
};
type ServerGenerationTask = {
    id: string;
    workspaceId: string;
    type: string;
    status: string;
    progress: number;
    idempotencyKey: string;
    productId: string | null;
    videoId: string | null;
    inputAssetId?: string | null;
    outputAssetId?: string | null;
    parameters?: unknown;
    provider?: string | null;
    model?: string | null;
    promptVersion?: string | null;
    providerResult?: unknown;
    costAmount?: number | string | null;
    costCurrency?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    createdAt: string;
    updatedAt: string;
  };
type ServerAnalyticsReport = {
  summary: {
    gmv: number | string;
    orders: number | string;
    spend: number | string;
    roi: number | string;
    refundRate: number | string;
    contentConversionRate?: number | string;
    budgetUsageRate?: number | string;
    materialOutputEfficiency?: number | string;
    budget?: number | string;
    approvedMaterials?: number | string;
    generationTasks?: number | string;
  };
  meta?: {
    period: string;
    periodStart: string;
    periodEnd: string;
    timezone: string;
    currency: string;
    generatedAt: string;
    metrics: Record<string, { key: string; name: string; formula: string; unit: string; period: string; source: string; updatedAt: string | null; freshness: 'realtime' | 'delayed' | 'estimated'; realtime: boolean }>;
  };
  contentFunnel: Array<{ label: string; value: number; color: string }>;
  trafficFunnel?: Array<{ label: string; value: number; color: string }>;
  roiTrend: Array<{ label: string; color: string; points: Array<{ label: string; value: number }> }>;
  channelContribution: Array<{ label: string; value: number; color: string }>;
  suggestions: Array<{ id: string; title: string; description: string; severity: 'info' | 'warning' | 'critical'; applied: boolean }>;
};

type ServerFinanceResponse = {
  summary: { budget: number | string; spend: number | string; gmv: number | string; roi: number | string };
  items: Array<{ id: string; name: string; budget: number | string; spend: number | string; gmv: number | string; roi: number | string; status: string }>;
};

type ServerCampaignPerformance = {
  workspaceId: string;
  currency: string;
  timezone: string;
  generatedAt: string;
  summary: {
    spend: number | string;
    storedGmv: number | string;
    netGmv: number | string;
    grossGmv: number | string;
    refundAmount: number | string;
    refundRate: number | string;
    orders: number | string;
    roi: number | string;
  };
  items: Array<{
    id: string;
    name: string;
    status: string;
    spend: number | string;
    storedGmv: number | string;
    orders: number | string;
    netGmv: number | string;
    grossGmv: number | string;
    refundAmount: number | string;
    refundRate: number | string;
    roi: number | string;
    updatedAt: string | null;
  }>;
};

type ServerReviewSummary = {
  categories: Array<{ type: 'video' | 'campaign' | 'generation'; count: number | string }> | undefined;
  total: number | string | undefined;
  generatedAt?: string;
} | Array<{ type: 'video' | 'campaign' | 'generation'; count: number | string }>;

type ServerAnalyticsOverview = {
  workspaceId: string;
  periodStart: string;
  periodEnd: string;
  currency?: string;
  metrics: {
    gmv?: { value: number | string; unit?: string };
    spend?: { value: number | string; unit?: string };
    roi?: { value: number | string };
    campaignCount?: { value: number | string; unit?: string };
  };
  generatedAt: string;
};

type ServerSelectionSnapshot = {
  id: string;
  workspaceId: string;
  name: string | null;
  productIds: string[];
  filters: Record<string, unknown>;
  sourcePeriod: string | null;
  createdBy: string;
  createdAt: string;
};

type ServerProductPage = { items?: ServerProduct[]; total?: number; pageInfo?: unknown } | ServerProduct[];
type ServerCampaignPage = { items?: ServerCampaign[]; total?: number; pageInfo?: unknown } | ServerCampaign[];
type ServerVideoMaterialPage = { items?: ServerVideoMaterial[]; total?: number; pageInfo?: unknown } | ServerVideoMaterial[];
type ServerPlatformConnection = {
  id: string;
  platformCode: string;
  displayName: string;
  status: string;
  authState?: string;
  lastSyncAt?: string | null;
  lastError?: string | null;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
};

type ServerPlatformConnectionPage = { items?: ServerPlatformConnection[]; total?: number; pageInfo?: unknown } | ServerPlatformConnection[];

type ServerPlatformConnectionSyncMaterials = {
  accepted?: boolean;
  jobId?: string;
  connectionId?: string;
  platformCode?: string;
};

type ServerPlatformConnectionOrderSync = {
  connectionId: string;
  platformCode: string;
  cursor: string | null;
  hasMore?: boolean;
  result: PlatformConnectionOrderSyncResult['result'];
};

type ServerPlatformConnectionSyncStatus = {
  id?: string;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
  details?: unknown;
};

type ServerAdAccount = {
  id: string;
  workspaceId: string;
  platform: string;
  externalAccountId: string;
  displayName: string;
  status: AdAccount['status'];
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};

type ServerAdAccountPage = { items?: ServerAdAccount[]; total?: number; pageInfo?: unknown } | ServerAdAccount[];

function mapAdAccount(record: ServerAdAccount): AdAccount {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    platform: record.platform,
    externalAccountId: record.externalAccountId,
    displayName: record.displayName,
    status: record.status,
    metadata: record.metadata ?? {},
    createdAt: record.createdAt ?? '',
    updatedAt: record.updatedAt ?? '',
  };
}
type ServerResourcePage<T> = { items?: T[]; total?: number; pageInfo?: unknown } | T[];

type ServerOrder = {
  id: string;
  workspaceId: string;
  platform: string;
  externalOrderId: string;
  productId?: string | null;
  campaignId?: string | null;
  amount: number | string;
  amountMinor?: number | string | null;
  currency: string;
  status: Order['status'];
  refundAmount: number | string;
  refundAmountMinor?: number | string | null;
  orderedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

function mapOrder(record: ServerOrder): Order {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    platform: record.platform,
    externalOrderId: record.externalOrderId,
    productId: record.productId ?? null,
    campaignId: record.campaignId ?? null,
    amount: asNumber(record.amountMinor ?? record.amount),
    currency: record.currency,
    status: record.status,
    refundAmount: asNumber(record.refundAmountMinor ?? record.refundAmount),
    orderedAt: record.orderedAt ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toResourceItems<T>(data: ServerResourcePage<T>): T[] {
  return Array.isArray(data) ? data : (data.items ?? []);
}


function mapRbacRole(record: RbacRole): RbacRole {
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    scope: record.scope,
    status: record.status,
    isSystem: Boolean(record.isSystem),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapWorkspaceMember(record: WorkspaceMember): WorkspaceMember {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    userId: record.userId,
    userEmail: record.userEmail,
    userDisplayName: record.userDisplayName,
    role: record.role,
    createdAt: record.createdAt,
  };
}

function mapBrandSummary(record: BrandSummary): BrandSummary {
  return {
    ...record,
    metadata: { ...(record.metadata ?? {}) },
  };
}

function mapBrandAccessGrant(record: BrandAccessGrantRecord): BrandAccessGrantRecord {
  return {
    ...record,
    actions: [...record.actions],
  };
}

function mapRbacRoleBinding(record: RbacRoleBinding): RbacRoleBinding {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    membershipId: record.membershipId,
    userId: record.userId,
    userEmail: record.userEmail,
    userDisplayName: record.userDisplayName,
    roleId: record.roleId,
    roleCode: record.roleCode,
    roleName: record.roleName,
    roleScope: record.roleScope,
    resource: record.resource,
    resourceId: record.resourceId,
    actions: record.actions,
    expiresAt: record.expiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapRbacAuditLog(record: RbacAuditLog): RbacAuditLog {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    actorUserId: record.actorUserId,
    action: record.action,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    requestId: record.requestId,
    result: record.result,
    details: record.details,
    createdAt: record.createdAt,
  };
}

function mapBudgetFromCampaign(campaign: ServerCampaign): Budget {
  const status: Budget['status'] = campaign.status === 'active' ? 'active' : campaign.status === 'paused' ? 'paused' : 'closed';
  return {
    id: campaign.id,
    workspaceId: campaign.workspaceId,
    campaignId: campaign.id,
    channel: campaign.adAccountId ?? 'all',
    amount: asNumber(campaign.dailyBudget),
    spent: asNumber(campaign.spend),
    startAt: campaign.startAt,
    endAt: campaign.endAt,
    status,
    createdAt: campaign.createdAt,
    updatedAt: campaign.updatedAt,
  };
}
function toQueryString(input?: Record<string, unknown>): string {
  if (!input) return '';
  const params = new URLSearchParams();
  Object.entries(input).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      if (value.length === 0) return;
      const serialized = value.map((item) => String(item)).join(',');
      if (!serialized) return;
      params.set(key, serialized);
      return;
    }
    const serialized = String(value);
    if (serialized.trim() === '') return;
    params.set(key, serialized);
  });
  const result = params.toString();
  return result ? `?${result}` : '';
}

function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

type ServerCampaignSyncMetrics = {
  impressions?: unknown;
  clicks?: unknown;
  spend?: unknown;
  gmv?: unknown;
};

function readSyncMetrics(metadata: unknown): ServerCampaignSyncMetrics {
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const record = metadata as Record<string, unknown>;
    if (record.sync && typeof record.sync === 'object' && !Array.isArray(record.sync)) {
      return record.sync as ServerCampaignSyncMetrics;
    }
  }
  return {};
}

function normalizeParameters(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function toIso(date: string, endOfDay: boolean): string {
  const normalized = date.length >= 10 ? date.slice(0, 10) : date;
  const time = endOfDay ? '23:59:59' : '00:00:00';
  return new Date(`${normalized}T${time}+08:00`).toISOString();
}

function toDateOnly(iso: string | null | undefined): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapProductSelection(record: ServerProductSelectionRecord): Product {
  const metrics = record.metrics ?? record.metadata ?? {};
  const metadata = record.metadata ?? {};
  const metric = (key: string): number | null => {
    const value = Object.prototype.hasOwnProperty.call(metrics, key)
      ? metrics[key]
      : record[key as keyof ServerProductSelectionRecord];
    return asNullableNumber(value);
  };
  const categoryPath = record.categoryPath ?? [];
  // 新选品协议为四级路径：行业 / 一级 / 二级 / 三级；兼容旧版三段路径。
  const offset = categoryPath.length >= 4 ? 1 : 0;
  return {
    id: record.id,
    name: record.title ?? record.name ?? record.id,
    category: categoryPath[offset] ?? categoryPath[0] ?? '未分类',
    subcategory: categoryPath[offset + 1] ?? categoryPath[1] ?? '',
    leafCategory: categoryPath[offset + 2] ?? categoryPath[2] ?? '',
    gmv: metric('gmv'),
    growth: metric('growth'),
    conversionRate: metric('conversionRate'),
    sales: metric('sales'),
    price: metric('price'),
    settlement: metric('settlement'),
    commissionRate: metric('commissionRate'),
    score: metric('score'),
    imageUrl: record.imageUrl ?? (typeof metadata.imageUrl === 'string' ? metadata.imageUrl : null),
    source: record.source ?? (typeof metadata.source === 'string' ? metadata.source : undefined),
    metadata,
  };
}

function mapProduct(record: ServerProduct): Product {
  const meta = record.metrics ?? record.metadata ?? {};
  const metric = (key: string): number => {
    const value = meta[key];
    return asNumber(value);
  };
  return {
    id: record.id,
    name: record.title,
    category: record.categoryPath?.[0] ?? '未分类',
    subcategory: record.categoryPath?.[1] ?? '',
    leafCategory: record.categoryPath?.[2] ?? '',
    gmv: metric('gmv'),
    growth: metric('growth'),
    conversionRate: metric('conversionRate'),
    sales: metric('sales'),
    price: metric('price'),
    settlement: metric('settlement'),
    commissionRate: metric('commissionRate'),
    score: metric('score'),
  };
}

function mapVideo(record: ServerVideoMaterial): VideoMaterial {
  const reviewStatus = record.reviewStatus === "pending" || record.reviewStatus === "approved" || record.reviewStatus === "rejected"
    ? record.reviewStatus
    : undefined;
  const copyrightStatus = record.copyrightStatus === "safe" || record.copyrightStatus === "review" || record.copyrightStatus === "risk" || record.copyrightStatus === "unknown"
    ? record.copyrightStatus
    : undefined;
  const metadata = record.metadata && typeof record.metadata === "object" ? record.metadata as Record<string, unknown> : {};
  const scriptHooks = Array.isArray(metadata.scriptHooks) ? metadata.scriptHooks.filter((item): item is string => typeof item === "string") : undefined;
  return {
    id: record.id,
    productId: record.productId ?? "",
    title: record.title,
    creatorName: record.creatorName ?? "未知达人",
    platform: record.platform ?? "未知平台",
    reviewStatus,
    score: typeof record.score === "number" ? record.score : asNumber(record.score),
    copyrightStatus,
    copyrightHint: typeof record.copyrightHint === "string" && record.copyrightHint.trim() ? record.copyrightHint : undefined,
    scriptHooks,
    spokenScript: typeof metadata.spokenScript === "string" && metadata.spokenScript.trim() ? metadata.spokenScript : undefined,
    publishCopy: typeof metadata.publishCopy === "string" && metadata.publishCopy.trim() ? metadata.publishCopy : undefined,
    views: asNumber(record.views),
    conversionRate: asNumber(record.conversionRate),
    durationSeconds: asNumber(record.durationSeconds),
  };
}


function campaignRuleDecision(metadata: unknown): CampaignRuleDecision | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const sync = (metadata as { sync?: unknown }).sync;
  if (!sync || typeof sync !== 'object') return null;
  const decisions = (sync as { decisions?: unknown }).decisions;
  if (!decisions || typeof decisions !== 'object') return null;
  const raw = decisions as Record<string, unknown>;
  const num = (value: unknown): number => { const parsed = Number(value ?? 0); return Number.isFinite(parsed) ? parsed : 0; };
  return {
    evaluatedAt: typeof raw.evaluatedAt === 'string' ? raw.evaluatedAt : '',
    spend: num(raw.spend),
    gmv: num(raw.gmv),
    roi: num(raw.roi),
    targetRoi: num(raw.targetRoi),
    stopLossTriggered: raw.stopLossTriggered === true,
    autoScaleTriggered: raw.autoScaleTriggered === true,
    nextStatus: typeof raw.nextStatus === 'string' ? raw.nextStatus : null,
    allowedBudgetIncreasePercent: num(raw.allowedBudgetIncreasePercent),
    appliedAction: raw.appliedAction === 'auto_pause' || raw.appliedAction === 'auto_scale' ? raw.appliedAction : null,
    previousBudget: num(raw.previousBudget),
    nextBudget: raw.nextBudget == null ? null : num(raw.nextBudget),
    externalActionStatus: typeof raw.externalActionStatus === 'string' ? raw.externalActionStatus : null,
    executionError: typeof raw.executionError === 'string' ? raw.executionError : null,
  };
}

function campaignRules(metadata: unknown): CampaignRules | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const candidate = (metadata as { rules?: unknown }).rules;
  if (!candidate || typeof candidate !== 'object') return null;
  const raw = candidate as Partial<CampaignRules>;
  return {
    stopLoss: Boolean(raw.stopLoss),
    autoScale: Boolean(raw.autoScale),
    ...(raw.stopLossThreshold ? { stopLossThreshold: raw.stopLossThreshold } : {}),
    ...(raw.autoScaleThreshold ? { autoScaleThreshold: raw.autoScaleThreshold } : {}),
  };
}

function mapCampaignStatus(status: ServerCampaignStatus): Campaign['status'] {
  switch (status) {
    case 'rejected':
    case 'draft':
      return 'draft';
    case 'pending_review':
      return 'pending_review' as Campaign['status'];
    case 'approved':
      return 'ready';
    case 'active':
      return 'running';
    case 'paused':
      return 'paused';
    case 'completed':
    case 'failed':
      return 'ended';
    default:
      return 'draft';
  }
}

function mapCampaign(campaign: ServerCampaign, accountId = ''): Campaign {
  const spend = asNumber(campaign.spend);
  const gmv = asNumber(campaign.gmv);
  const sync = readSyncMetrics(campaign.metadata);
  const rules = campaignRules(campaign.metadata);
  return {
    id: campaign.id,
    accountId,
    productId: campaign.productId,
    videoId: campaign.videoId ?? '',
    dailyBudget: asNumber(campaign.dailyBudget),
    start: toDateOnly(campaign.startAt),
    end: toDateOnly(campaign.endAt),
    targetRoi: asNumber(campaign.targetRoi),
    status: mapCampaignStatus(campaign.status),
    spend,
    views: asNumber(sync.impressions),
    conversion: asNumber(sync.clicks),
    roi: spend > 0 ? Number((gmv / spend).toFixed(3)) : 0,
    rules: rules ?? undefined,
  };
}

function mapAsset(record: ServerAsset): PlatformAsset {
  return {
    id: record.id,
    assetType: (record.assetType ?? 'video') as PlatformAsset['assetType'],
    mimeType: record.mimeType ?? '',
    byteSize: asNumber(record.byteSize),
    durationSeconds: asNumber(record.durationSeconds),
    status: record.status ?? 'ready',
    sourceAssetId: record.sourceAssetId ?? '',
  };
}

function mapGenerationTask(record: ServerGenerationTask): GenerationTask {
  return {
    id: record.id,
    type: record.type,
    status: record.status,
    progress: asNumber(record.progress),
    productId: record.productId ?? '',
    videoId: record.videoId ?? '',
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    inputAssetId: record.inputAssetId ?? undefined,
    outputAssetId: record.outputAssetId ?? undefined,
    provider: record.provider ?? undefined,
    model: record.model ?? undefined,
    promptVersion: record.promptVersion ?? undefined,
    providerResult: record.providerResult,
    costAmount: record.costAmount == null ? undefined : asNumber(record.costAmount),
    costCurrency: record.costCurrency ?? undefined,
    errorCode: record.errorCode ?? undefined,
    errorMessage: record.errorMessage ?? undefined,
    parameters: normalizeParameters(record.parameters),
  };
}
function mapGenerationVersion(record: ServerGenerationVersion): GenerationVersion {
  return {
    id: record.id,
    taskId: record.taskId,
    version: asNumber(record.version),
    origin: record.origin === 'manual-edit' ? 'manual-edit' : 'generated',
    provider: record.provider ?? undefined,
    model: record.model ?? undefined,
    promptVersion: record.promptVersion ?? undefined,
    inputAssetIds: Array.isArray(record.inputAssetIds) ? record.inputAssetIds : [],
    outputAssetIds: Array.isArray(record.outputAssetIds) ? record.outputAssetIds : [],
    parameters: normalizeParameters(record.parameters) ?? {},
    cost: record.cost == null ? undefined : asNumber(record.cost),
    createdBy: record.createdBy ?? undefined,
    createdAt: record.createdAt,
  };
}

function mapPlatformConnection(record: ServerPlatformConnection): PlatformConnection {
  return {
    id: record.id,
    platformCode: record.platformCode,
    displayName: record.displayName,
    status: record.status,
    authState: record.authState ?? 'unauthorized',
    lastSyncAt: record.lastSyncAt ?? null,
    lastError: record.lastError ?? null,
    metadata: record.metadata,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapPlatformConnectionSyncMaterials(record: ServerPlatformConnectionSyncMaterials, id: string): PlatformConnectionSyncMaterialsResult {
  return {
    accepted: Boolean(record.accepted),
    jobId: record.jobId ?? '',
    connectionId: record.connectionId ?? id,
    platformCode: record.platformCode ?? '',
  };
}

function mapPlatformConnectionSync(record: ServerPlatformConnectionSyncStatus): PlatformConnectionSyncStatus {
  return {
    id: record.id,
    status: record.status,
    lastSyncAt: record.lastSyncAt ?? null,
    lastError: record.lastError ?? null,
    details: record.details,
  };
}

type ServerAnalyticsView = {
  id: string;
  workspaceId: string;
  name: string;
  viewType: AnalyticsView['viewType'];
  config: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

function mapAnalyticsView(record: ServerAnalyticsView): AnalyticsView {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    name: record.name,
    viewType: record.viewType,
    config: record.config ?? {},
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function newIdempotencyKey(): string {
  const cryptoImpl = globalThis.crypto;
  return typeof cryptoImpl?.randomUUID === 'function'
    ? cryptoImpl.randomUUID()
    : `task-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createServerApi({ baseUrl, fetchImpl = fetch, getWorkspaceId }: ServerApiOptions): ServerApi {
  const root = baseUrl.replace(/\/$/, '');
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const workspaceId = getWorkspaceId?.();
    const headers = new Headers(init?.headers);
    if (workspaceId && !headers.has("x-workspace-id")) headers.set("x-workspace-id", workspaceId);
    const requestInit: RequestInit = workspaceId ? { ...init, headers } : init ?? {};
    const response = await fetchImpl(`${root}${path}`, { credentials: "include", ...requestInit });
    let body: ApiEnvelope<T>;
    try {
      body = await response.json() as ApiEnvelope<T>;
    } catch {
      throw new Error(`API returned invalid JSON (${response.status})`);
    }
    if (!response.ok || body.error) throw new ServerApiError(body.error?.message ?? `API request failed (${response.status})`, body.error?.code, response.status);
    return body.data;
  };

  const post = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });

  const put = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });

  const patch = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });

  const del = <T>(path: string): Promise<T> =>
    request<T>(path, { method: 'DELETE' });

  return {
    workspaces: {
      list: async (options) => {
        const data = await request<{ items: WorkspaceSummary[] } | WorkspaceSummary[]>("/api/v1/workspaces");
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error("Server API request failed");
        if (options?.empty) return [];
        return items;
      },
      select: async (id, options) => {
        if (options?.fail) throw new Error("Server API request failed");
        await post("/api/v1/workspaces/" + id + "/select", {});
        const data = await request<{ items: WorkspaceSummary[] } | WorkspaceSummary[]>("/api/v1/workspaces");
        const items = Array.isArray(data) ? data : data.items;
        return items.find((item) => item.id === id) ?? { id, name: id, timezone: "UTC", role: "member" };
      },
      listMembers: async (id, options) => {
        const data = await request<{ items: WorkspaceMember[] } | WorkspaceMember[]>(`/api/v1/workspaces/${id}/members`);
        if (options?.fail) throw new Error("Server API request failed");
        if (options?.empty) return [];
        return toResourceItems(data).map(mapWorkspaceMember);
      },
      addMember: async (id, input) => {
        const record = await post<WorkspaceMember>(`/api/v1/workspaces/${id}/members`, {
          email: input.email,
          role: input.role,
        });
        if (input.fail) throw new Error("Server API request failed");
        return mapWorkspaceMember(record);
      },
      updateMember: async (id, membershipId, input) => {
        const record = await patch<WorkspaceMember>(`/api/v1/workspaces/${id}/members/${membershipId}`, {
          role: input.role,
        });
        if (input.fail) throw new Error("Server API request failed");
        return mapWorkspaceMember(record);
      },
      removeMember: async (id, membershipId, options) => {
        const record = await del<{ deleted: boolean; id: string }>(`/api/v1/workspaces/${id}/members/${membershipId}`);
        if (options?.fail) throw new Error("Server API request failed");
        return record;
      },
    },
    brands: {
      list: async (options) => {
        const data = await request<{ items: BrandSummary[] } | BrandSummary[]>('/api/v1/brands');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return toResourceItems(data).map(mapBrandSummary);
      },
      create: async (input) => {
        const record = await post<BrandSummary>('/api/v1/brands', {
          name: input.name,
          metadata: input.metadata ?? {},
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapBrandSummary(record);
      },
    },
    brandAccessGrants: {
      list: async (input) => {
        const data = await request<PaginatedResult<BrandAccessGrantRecord>>(`/api/v1/brand-access-grants${toQueryString({
          page: input?.page,
          pageSize: input?.pageSize,
          brandId: input?.brandId,
          activeOnly: input?.activeOnly,
        })}`);
        if (input?.fail) throw new Error("Server API request failed");
        if (input?.empty) {
          return { items: [], total: 0, pageInfo: { page: input?.page ?? 1, pageSize: input?.pageSize ?? 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false } };
        }
        return {
          items: (data.items ?? []).map(mapBrandAccessGrant),
          total: data.total,
          pageInfo: data.pageInfo,
        };
      },
      create: async (input) => {
        const record = await post<BrandAccessGrantRecord>("/api/v1/brand-access-grants", {
          granteeWorkspaceId: input.granteeWorkspaceId,
          brandId: input.brandId,
          actions: input.actions,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          resource: input.resource,
          resourceId: input.resourceId,
        });
        if (input.fail) throw new Error("Server API request failed");
        return mapBrandAccessGrant(record);
      },
      revoke: async (id, options) => {
        const record = await post<BrandAccessGrantRecord>(`/api/v1/brand-access-grants/${id}/revoke`, {});
        if (options?.fail) throw new Error("Server API request failed");
        return mapBrandAccessGrant(record);
      },
    },
    products: {
      list: async (filters: ProductFilters & MockRequestOptions & { page?: number; pageSize?: number }) => {
        const data = await request<{ items: ServerProduct[] } | ServerProduct[]>(`/api/v1/products${toQueryString({
          categoryPath: filters.categoryPath,
          leaderboard: filters.leaderboard === 'rank' ? undefined : filters.leaderboard,
          period: filters.period === '全部周期' ? undefined : filters.period,
          keyword: filters.keyword,
          priceRange: filters.priceRange === '全部GMV' ? undefined : filters.priceRange,
          page: filters.page,
          pageSize: filters.pageSize,
        })}`);
        const items = Array.isArray(data) ? data : data.items;
        return items.map(mapProduct);
      },
    },
    productSelection: {
      categories: async (input) => {
        const industry = input?.industry && !input.industry.startsWith('全部') ? input.industry : undefined;
        const data = await request<ServerProductSelectionCategories>(`/api/v1/product-selection/categories${toQueryString({ industry, parentId: input?.parentId, source: productSelectionSourceOverride })}`);
        const mapOption = (item: NonNullable<ServerProductSelectionCategories['industries']>[number], fallbackLevel: ProductSelectionOption['level']): ProductSelectionOption => {
          const id = item.id ?? item.value ?? item.name ?? item.label ?? '';
          return {
            id,
            name: item.name ?? item.label ?? item.value ?? item.id ?? id,
            level: (item.level === 'industry' || item.level === 'category' || item.level === 'subcategory' || item.level === 'leaf') ? item.level : fallbackLevel,
            ...(item.parentId ? { parentId: item.parentId } : {}),
            ...(item.count === undefined && item.productCount === undefined ? {} : { count: item.count ?? item.productCount }),
          };
        };
        return {
          industries: (data.industries ?? []).map((item) => mapOption(item, 'industry')),
          categories: (data.categories ?? []).map((item) => mapOption(item, 'category')),
          subcategories: (data.subcategories ?? []).map((item) => mapOption(item, 'subcategory')),
          leafCategories: (data.leafCategories ?? []).map((item) => mapOption(item, 'leaf')),
          source: data.source ?? 'server',
          syncedAt: data.syncedAt,
        };
      },
      filterOptions: async (input) => {
        const industry = input?.industry && !input.industry.startsWith('全部') ? input.industry : undefined;
        const categoryPath = (input?.categoryPath ?? []).filter((value) => value && !value.startsWith('全部'));
        const data = await request<ServerProductSelectionFilterOptions>(`/api/v1/product-selection/filter-options${toQueryString({ industry, categoryPath, source: productSelectionSourceOverride })}`);
        const mapOption = (item: ServerProductSelectionCategoryOption, fallbackLevel: ProductSelectionOption['level']): ProductSelectionOption => {
          const id = item.id ?? item.value ?? item.name ?? item.label ?? '';
          return {
            id,
            name: item.name ?? item.label ?? item.value ?? item.id ?? id,
            level: (item.level === 'industry' || item.level === 'category' || item.level === 'subcategory' || item.level === 'leaf') ? item.level : fallbackLevel,
            ...(item.parentId ? { parentId: item.parentId } : {}),
            ...(item.count === undefined && item.productCount === undefined ? {} : { count: item.count ?? item.productCount }),
          };
        };
        const mapOptions = (items: ServerProductSelectionCategoryOption[] | undefined, fallbackLevel: ProductSelectionOption['level']) => (items ?? []).map((item) => mapOption(item, fallbackLevel));
        return {
          industries: mapOptions(data.industries, 'industry'),
          categories: mapOptions(data.categories, 'category'),
          subcategories: mapOptions(data.subcategories, 'subcategory'),
          leafCategories: mapOptions(data.leafCategories, 'leaf'),
          periods: mapOptions(data.periods, 'category'),
          leaderboards: mapOptions(data.leaderboards, 'category'),
          gmvRanges: mapOptions(data.gmvRanges, 'category'),
          source: data.source ?? 'server',
          syncedAt: data.syncedAt,
        } satisfies ProductSelectionFilterOptions;
      },
      list: async (input) => {
        const industry = input.industry && !input.industry.startsWith('全部') ? input.industry : undefined;
        const categoryPath = input.categoryPath.filter((value) => value && !value.startsWith('全部'));
        const data = await request<ServerProductSelectionResponse | ServerProductSelectionRecord[]>(`/api/v1/product-selection/products${toQueryString({
          industry,
          categoryPath,
          leaderboard: input.leaderboard === 'rank' ? undefined : input.leaderboard,
          period: input.period === '全部周期' ? undefined : input.period,
          keyword: input.keyword,
          gmvRange: input.priceRange === '全部GMV' ? undefined : input.priceRange,
          source: productSelectionSourceOverride,
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 20,
        })}`);
        const payload = Array.isArray(data) ? { items: data, total: data.length } : data;
        const page = payload.pageInfo?.page ?? payload.page ?? input.page ?? 1;
        const pageSize = payload.pageInfo?.pageSize ?? payload.pageSize ?? input.pageSize ?? 20;
        const total = payload.total ?? payload.items?.length ?? 0;
        const totalPages = payload.pageInfo?.totalPages ?? (total ? Math.ceil(total / pageSize) : 0);
        return {
          items: (payload.items ?? []).map(mapProductSelection),
          total,
          page,
          pageSize,
          totalPages,
          hasNextPage: payload.pageInfo?.hasNextPage ?? page < totalPages,
          hasPreviousPage: payload.pageInfo?.hasPreviousPage ?? page > 1,
          source: payload.source ?? 'server',
          fallback: payload.fallback ?? false,
          fallbackReason: payload.fallbackReason,
          syncedAt: payload.syncedAt,
        } satisfies ProductSelectionPage;
      },
    },
    videos: {
      list: async (filters: VideoFilters & MockRequestOptions & { page?: number; pageSize?: number }) => {
        const data = await request<{ items: ServerVideoMaterial[] } | ServerVideoMaterial[]>(
          `/api/v1/video-materials${toQueryString({
            keyword: filters.keyword,
            platform: filters.platform === '全部平台' ? undefined : filters.platform,
            sort: filters.sort === 'rank' ? undefined : filters.sort,
            duration: filters.duration === '全部时长' ? undefined : filters.duration,
            period: filters.period === '近7天' ? undefined : filters.period,
            creatorLevel: filters.creatorLevel === '全部达人' ? undefined : filters.creatorLevel,
            reviewStatus: filters.reviewStatus,
            favoriteOnly: filters.favoriteOnly ? true : undefined,
            productIds: filters.productIds,
            page: filters.page,
            pageSize: filters.pageSize,
          })}`,
        );
        const items = Array.isArray(data) ? data : data.items;
        return items.map(mapVideo);
      },
    },
    selectionSnapshots: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerSelectionSnapshot[] } | ServerSelectionSnapshot[]>('/api/v1/selection-snapshots?page=1&pageSize=100');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        const items = Array.isArray(data) ? data : data.items ?? [];
        return items.map((record) => ({
          id: record.id,
          workspaceId: record.workspaceId,
          name: record.name ?? null,
          productIds: record.productIds ?? [],
          filters: record.filters ?? {},
          sourcePeriod: record.sourcePeriod ?? null,
          createdBy: record.createdBy,
          createdAt: record.createdAt,
        }));
      },
      create: async (input) => {
        const record = await post<ServerSelectionSnapshot>('/api/v1/selection-snapshots', {
          name: input.name,
          productIds: input.productIds,
          filters: input.filters ?? {},
          sourcePeriod: input.sourcePeriod,
        });
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
    },
    content: {
      generate: async (input: FissionInput & MockRequestOptions) => {
        const task = await post<ServerGenerationTask>('/api/v1/generation-tasks', {
          type: 'batch-fission',
          idempotencyKey: newIdempotencyKey(),
          productId: input.productId || undefined,
          videoId: input.videoId || undefined,
          parameters: { count: input.count, analysis: input.analysis },
          async: true,
        });
        if (input.empty) return [];
        return [{
          id: task.id,
          productId: task.productId ?? input.productId,
          videoId: task.videoId ?? input.videoId,
          version: 1,
          title: `裂变生成任务已排队（${task.id.slice(0, 8)}）`,
        }];
      },
    },
    campaigns: {
      update: async (id: string, input: Partial<CampaignDraft> & MockRequestOptions) => {
        const next = await patch<ServerCampaign>(`/api/v1/campaigns/${id}`, {
          productId: input.productId,
          videoId: input.videoId || null,
          dailyBudget: input.dailyBudget,
          targetRoi: input.targetRoi,
          startAt: input.start ? toIso(input.start, false) : undefined,
          endAt: input.end ? toIso(input.end, true) : undefined,
          adAccountId: input.accountId || undefined,
          rules: input.rules,
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapCampaign(next, input.accountId ?? '');
      },
      save: async (input: CampaignDraft & MockRequestOptions) => {
        const campaign = await post<ServerCampaign>('/api/v1/campaigns', {
          productId: input.productId,
          videoId: input.videoId || null,
          name: `${input.productId} · 智能投放`,
          dailyBudget: input.dailyBudget,
          targetRoi: input.targetRoi,
          startAt: input.start ? toIso(input.start, false) : undefined,
          endAt: input.end ? toIso(input.end, true) : undefined,
          adAccountId: input.accountId || undefined,
          rules: input.rules,
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapCampaign(campaign, input.accountId);
      },
      metrics: async (id: string, input?: CampaignMetricListInput & MockRequestOptions) => {
        const data = await request<PaginatedResult<CampaignMetricSummary>>(
          `/api/v1/campaigns/${id}/metrics${toQueryString({page: input?.page,pageSize: input?.pageSize,periodStart: input?.periodStart,periodEnd: input?.periodEnd, })}`,
        );
        if (input?.fail) throw new Error('Server API request failed');
        if (input?.empty) {
          return { items: [], total: 0, pageInfo: { page: input?.page ?? 1, pageSize: input?.pageSize ?? 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false } };
        }
        return data;
      },
      intelligence: async (input: AdflowIntelligenceInput & MockRequestOptions) => {
        const data = await request<AdflowIntelligence>(
          `/api/v1/adflow/intelligence${toQueryString({
            productId: input.productId,
            videoId: input.videoId,
            budget: input.budget,
          })}`,
        );
        if (input.fail) throw new Error('Server API request failed');
        return data;
      },
      updateRules: async (id: string, rules: Partial<CampaignRules> & MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/rules`, { rules });
        if (rules.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      pause: async (id: string, options?: MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/pause`, {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      resume: async (id: string, options?: MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/resume`, {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      submit: async (id: string, options?: MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/submit`, {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      withdraw: async (id: string, options?: MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/withdraw`, {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      launch: async (id: string, options?: MockRequestOptions) => {
        const current = await request<ServerCampaign>(`/api/v1/campaigns/${id}`);
        let next = current;
        switch (current.status) {
          case 'approved':
            next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/launch`, {});
            break;
          case 'active':
            break;
          case 'paused':
            next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/resume`, {});
            break;
          case 'draft':
          case 'rejected':
            throw new Error('请先提交草稿审核，通过后再投放');
          case 'pending_review':
            throw new Error('投流计划尚在审核中，请先到审核中心通过后再投放');
          default:
            throw new Error(`Campaign in status '${current.status}' cannot be launched`);
        }
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      sync: async (id: string, options?: MockRequestOptions) => {
        const next = await post<ServerCampaign>(`/api/v1/campaigns/${id}/sync`, {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      list: async (options?: MockRequestOptions & { status?: string; page?: number; pageSize?: number }) => {
        const data = await request<{ items: ServerCampaign[] } | ServerCampaign[]>(
          `/api/v1/campaigns${toQueryString({
            status: options?.status,
            page: options?.page,
            pageSize: options?.pageSize,
          })}`,
        );
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map((item): CampaignSummary => {
          const campaign = mapCampaign(item, item.adAccountId ?? '');
          return {
            id: item.id,
            productId: item.productId,
            videoId: item.videoId ?? '',
            status: campaign.status,
            budget: campaign.dailyBudget,
            spend: campaign.spend,
            gmv: asNumber(item.gmv),
            roi: campaign.roi,
            targetRoi: campaign.targetRoi,
            startAt: item.startAt ?? undefined,
            endAt: item.endAt ?? undefined,
            accountId: item.adAccountId ?? undefined,
            syncStatus: item.syncStatus ?? undefined,
            views: campaign.views,
            clicks: campaign.conversion,
            conversion: campaign.conversion,
            rules: campaign.rules,
            ruleDecision: campaignRuleDecision(item.metadata),
          };
        });
      },
      orders: async (id: string, options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<ServerOrder>>(`/api/v1/campaigns/${id}/orders`);
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapOrder);
      },
      attributions: async (id: string, options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<AttributionRecord>>(`/api/v1/campaigns/${id}/attributions`);
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    assets: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerAsset[] } | ServerAsset[]>('/api/v1/assets');
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapAsset);
      },
      uploadUrl: async (input) => {
        const record = await post<PlatformAssetUploadUrl & { signedUrl?: string }>('/api/v1/assets/upload-url', {
          assetType: input.assetType,
          mimeType: input.mimeType,
          objectKey: input.objectKey,
        });
        return {
          uploadUrl: record.signedUrl ?? record.uploadUrl,
          expiresInSeconds: record.expiresInSeconds ?? 3600,
          objectKey: record.objectKey,
          method: record.method ?? 'PUT',
          headers: record.headers,
        };
      },
      updateStatus: async (id, input) => {
        const record = await patch<ServerAsset>('/api/v1/assets/' + id + '/status', { status: input.status });
        return mapAsset(record);
      },
    },
    generationTasks: {
      create: async (input: GenerationTaskCreateInput & MockRequestOptions) => {
        const record = await post<ServerGenerationTask>('/api/v1/generation-tasks', {
          type: input.type,
          idempotencyKey: newIdempotencyKey(),
          productId: input.productId || undefined,
          videoId: input.videoId || undefined,
          inputAssetId: input.inputAssetId || undefined,
          parameters: input.parameters ?? {},
          provider: input.provider || undefined,
          model: input.model || undefined,
          promptVersion: input.promptVersion || undefined,
          async: input.async,
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapGenerationTask(record);
      },
      list: async (input?: GenerationTaskListInput) => {
        const data = await request<{ items: ServerGenerationTask[] } | ServerGenerationTask[]>(`/api/v1/generation-tasks${toQueryString({
          status: input?.status,
          type: input?.type,
          page: input?.page ?? 1,
          pageSize: input?.pageSize ?? 20,
        })}`);
        const items = Array.isArray(data) ? data : data.items;
        if (input?.fail) throw new Error('Server API request failed');
        if (input?.empty) return [];
        return items.map(mapGenerationTask);
      },
      get: async (id: string, options?: MockRequestOptions) => {
        const record = await request<ServerGenerationTask>(`/api/v1/generation-tasks/${id}`);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) throw new Error('Server generation task not found');
        return mapGenerationTask(record);
      },
      cancel: async (id: string, options?: MockRequestOptions) => {
        const record = await post<ServerGenerationTask>(`/api/v1/generation-tasks/${id}/cancel`, {});
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) throw new Error('Server generation task not found');
        return mapGenerationTask(record);
      },
      retry: async (id: string, options?: MockRequestOptions) => {
        const record = await post<ServerGenerationTask>(`/api/v1/generation-tasks/${id}/retry`, {});
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) throw new Error('Server generation task not found');
        return mapGenerationTask(record);
      },
      versions: async (id: string, options?: MockRequestOptions) => {
        const data = await request<{ items?: ServerGenerationVersion[] } | ServerGenerationVersion[]>(`/api/v1/generation-tasks/${id}/versions`);
        const items = Array.isArray(data) ? data : (data.items ?? []);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapGenerationVersion);
      },
      createVersion: async (id: string, input: GenerationVersionCreateInput) => {
        const record = await post<ServerGenerationVersion>(`/api/v1/generation-tasks/${id}/versions`, input);
        return mapGenerationVersion(record);
      },
    },
    aiModels: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<{ items: AiModelConfig[] } | AiModelConfig[]>('/api/v1/ai-model-configs');
        const items = Array.isArray(data) ? data : (data.items ?? []);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
      create: async (input: AiModelConfigCreateInput & MockRequestOptions) => {
        const record = await post<AiModelConfig>('/api/v1/ai-model-configs', {
          name: input.name,
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          model: input.model,
          enabled: input.enabled,
          isDefault: input.isDefault,
        });
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
      update: async (id: string, input: AiModelConfigUpdateInput & MockRequestOptions) => {
        const record = await patch<AiModelConfig>(`/api/v1/ai-model-configs/${id}`, input);
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
      remove: async (id: string, options?: MockRequestOptions) => {
        const record = await del<{ deleted: boolean; id: string }>(`/api/v1/ai-model-configs/${id}`);
        if (options?.fail) throw new Error('Server API request failed');
        return record;
      },
      testModels: async (input: AiModelTestModelsInput & MockRequestOptions) => {
        const record = await post<AiModelTestModelsResult>('/api/v1/ai-model-configs/test-models', {
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
        });
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
    },
    prompts: {
      list: async (input?: PromptTemplateListInput & MockRequestOptions) => {
        const data = await request<{ items: PromptTemplate[] } | PromptTemplate[]>(`/api/v1/prompts${toQueryString({
          page: String(input?.page ?? 1),
          pageSize: String(input?.pageSize ?? 20),
          kind: input?.kind,
          status: input?.status,
        })}`);
        const items = Array.isArray(data) ? data : (data.items ?? []);
        if (input?.fail) throw new Error('Server API request failed');
        if (input?.empty) return [];
        return items;
      },
      get: async (id: string, options?: MockRequestOptions) => {
        const record = await request<PromptTemplate>(`/api/v1/prompts/${id}`);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) throw new Error('Server prompt template not found');
        return record;
      },
      create: async (input: PromptTemplateCreateInput & MockRequestOptions) => {
        const record = await post<PromptTemplate>('/api/v1/prompts', {
          name: input.name,
          kind: input.kind,
          description: input.description,
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          variables: input.variables,
          changelog: input.changelog,
        });
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
      update: async (id: string, input: PromptTemplateUpdateInput & MockRequestOptions) => {
        const record = await patch<PromptTemplate>(`/api/v1/prompts/${id}`, input);
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
      createVersion: async (id: string, input: PromptVersionCreateInput & MockRequestOptions) => {
        const record = await post<PromptVersion>(`/api/v1/prompts/${id}/versions`, input);
        if (input.fail) throw new Error('Server API request failed');
        return record;
      },
      remove: async (id: string, options?: MockRequestOptions) => {
        const record = await request<{ deleted: boolean; id: string }>(`/api/v1/prompts/${id}`, { method: 'DELETE' });
        if (options?.fail) throw new Error('Server API request failed');
        return record;
      },
    },
    analytics: {
      campaignPerformance: async (options?: MockRequestOptions): Promise<CampaignPerformanceReport> => {
        const report = await request<ServerCampaignPerformance>('/api/v1/analytics/campaign-performance');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return {
          workspaceId: '',
          currency: 'CNY',
          timezone: 'Asia/Shanghai',
          generatedAt: new Date().toISOString(),
          summary: { spend: 0, storedGmv: 0, netGmv: 0, grossGmv: 0, refundAmount: 0, refundRate: 0, orders: 0, roi: 0 },
          items: [],
        };
        const number = (value: number | string): number => asNumber(value);
        return {
          workspaceId: report.workspaceId,
          currency: report.currency,
          timezone: report.timezone,
          generatedAt: report.generatedAt,
          summary: {
            spend: number(report.summary.spend),
            storedGmv: number(report.summary.storedGmv),
            netGmv: number(report.summary.netGmv),
            grossGmv: number(report.summary.grossGmv),
            refundAmount: number(report.summary.refundAmount),
            refundRate: number(report.summary.refundRate),
            orders: number(report.summary.orders),
            roi: number(report.summary.roi),
          },
          items: report.items.map((item) => ({
            id: item.id,
            name: item.name,
            status: item.status,
            spend: number(item.spend),
            storedGmv: number(item.storedGmv),
            orders: number(item.orders),
            netGmv: number(item.netGmv),
            grossGmv: number(item.grossGmv),
            refundAmount: number(item.refundAmount),
            refundRate: number(item.refundRate),
            roi: number(item.roi),
            updatedAt: item.updatedAt,
          })),
        };
      },
      get: async (input: AnalyticsQuery & MockRequestOptions) => {
        const period = input.period === '30d' || input.period === '近30天' ? '30d' : '7d';
        const productId = input.productId && input.productId !== '全部已选商品' ? input.productId : undefined;
        const report = await request<ServerAnalyticsReport>(
          `/api/v1/analytics/report${toQueryString({ period, productId })}`,
        );
        if (input.empty) {
          return { summary: { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0 }, contentFunnel: [], trafficFunnel: [], roiTrend: [], channelContribution: [], suggestions: [] };
        }
        return {
          summary: {
            gmv: asNumber(report.summary.gmv),
            orders: asNumber(report.summary.orders),
            spend: asNumber(report.summary.spend),
            roi: asNumber(report.summary.roi),
            refundRate: asNumber(report.summary.refundRate),
            contentConversionRate: report.summary.contentConversionRate == null ? undefined : asNumber(report.summary.contentConversionRate),
            budgetUsageRate: report.summary.budgetUsageRate == null ? undefined : asNumber(report.summary.budgetUsageRate),
            materialOutputEfficiency: report.summary.materialOutputEfficiency == null ? undefined : asNumber(report.summary.materialOutputEfficiency),
            budget: report.summary.budget == null ? undefined : asNumber(report.summary.budget),
            approvedMaterials: report.summary.approvedMaterials == null ? undefined : asNumber(report.summary.approvedMaterials),
            generationTasks: report.summary.generationTasks == null ? undefined : asNumber(report.summary.generationTasks),
          },
          meta: report.meta
            ? {
                ...report.meta,
                metrics: (report.meta.metrics ?? {}) as NonNullable<AnalyticsReport['meta']>['metrics'],
              }
            : undefined,
          contentFunnel: report.contentFunnel ?? [],
          trafficFunnel: report.trafficFunnel ?? [],
          roiTrend: report.roiTrend ?? [],
          channelContribution: report.channelContribution ?? [],
          suggestions: report.suggestions ?? [],
        };
      },
      export: async (period: string, options?: MockRequestOptions) => {
        if (options?.fail) throw new Error('Server API request failed');
        const days = period === '30d' ? '30d' : '7d';
        const response = await fetchImpl(`${root}/api/v1/analytics/export?period=${days}`, { credentials: 'include' });
        if (!response.ok) throw new Error(`API request failed (${response.status})`);
        const text = await response.text();
        if (options?.empty) return '';
        return text;
      },
      aiCost: async (options?: MockRequestOptions) => {
        const report = await request<AiCostReport>('/api/v1/analytics/ai-cost');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return { workspaceId: '', generatedAt: new Date().toISOString(), summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] };
        return report;
      },
      views: {
        list: async (input?: AnalyticsViewListInput & MockRequestOptions) => {
          const data = await request<ServerResourcePage<ServerAnalyticsView>>(
            `/api/v1/analytics/views${toQueryString({
              page: String(input?.page ?? 1),
              pageSize: String(input?.pageSize ?? 20),
              viewType: input?.viewType,
            })}`,
          );
          const items = toResourceItems(data);
          if (input?.fail) throw new Error('Server API request failed');
          if (input?.empty) return [];
          return items.map(mapAnalyticsView);
        },
        get: async (id: string, options?: MockRequestOptions) => {
          const record = await request<ServerAnalyticsView>(`/api/v1/analytics/views/${id}`);
          if (options?.fail) throw new Error('Server API request failed');
          return mapAnalyticsView(record);
        },
        save: async (input: AnalyticsViewCreateInput & MockRequestOptions) => {
          const record = await post<ServerAnalyticsView>('/api/v1/analytics/views', {
            name: input.name,
            viewType: input.viewType,
            config: input.config,
          });
          if (input.fail) throw new Error('Server API request failed');
          return mapAnalyticsView(record);
        },
        update: async (id: string, input: AnalyticsViewUpdateInput & MockRequestOptions) => {
          const record = await put<ServerAnalyticsView>(`/api/v1/analytics/views/${id}`, {
            name: input.name,
            viewType: input.viewType,
            config: input.config,
          });
          if (input.fail) throw new Error('Server API request failed');
          return mapAnalyticsView(record);
        },
        result: async (id: string, options?: MockRequestOptions) => {
          const record = await request<MetricAggregationResult>(`/api/v1/analytics/views/${id}/result`);
          if (options?.fail) throw new Error('Server API request failed');
          return record;
        },
        remove: async (id: string, options?: MockRequestOptions) => {
          const record = await del<{ deleted: boolean; id: string }>(`/api/v1/analytics/views/${id}`);
          if (options?.fail) throw new Error('Server API request failed');
          return record;
        },
      },
    },
    dashboard: {
      get: async (options?: MockRequestOptions) => {
        const [overview, productPage, campaignPage, pendingPage] = await Promise.all([
          request<ServerAnalyticsOverview>('/api/v1/analytics/overview'),
          request<ServerProductPage>('/api/v1/products?page=1&pageSize=1'),
          request<ServerCampaignPage>('/api/v1/campaigns?page=1&pageSize=100'),
          request<ServerVideoMaterialPage>('/api/v1/video-materials?reviewStatus=pending&page=1&pageSize=1'),
        ]);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0, productCount: 0, activeCampaignCount: 0, pendingMaterialCount: 0 };
        const campaignItems = Array.isArray(campaignPage) ? campaignPage : (campaignPage.items ?? []);
        const productItems = Array.isArray(productPage) ? productPage : (productPage.items ?? []);
        const pendingItems = Array.isArray(pendingPage) ? pendingPage : (pendingPage.items ?? []);
        return {
          gmv: asNumber(overview.metrics?.gmv?.value),
          orders: 0,
          spend: asNumber(overview.metrics?.spend?.value),
          roi: asNumber(overview.metrics?.roi?.value),
          refundRate: 0,
          productCount: Number(Array.isArray(productPage) ? productPage.length : (productPage.total ?? productItems.length)),
          activeCampaignCount: campaignItems.filter((item) => item.status === 'active').length,
          pendingMaterialCount: Number(Array.isArray(pendingPage) ? pendingPage.length : (pendingPage.total ?? pendingItems.length)),
        };
      },
    },
    finance: {
      get: async (options?: MockRequestOptions) => {
        const data = await request<ServerFinanceResponse>('/api/v1/analytics/finance');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return { summary: { budget: 0, spend: 0, gmv: 0, roi: 0 }, items: [] };
        return {
          summary: {
            budget: asNumber(data.summary?.budget),
            spend: asNumber(data.summary?.spend),
            gmv: asNumber(data.summary?.gmv),
            roi: asNumber(data.summary?.roi),
          },
          items: (data.items ?? []).map((item) => ({
            id: item.id,
            name: item.name,
            budget: asNumber(item.budget),
            spend: asNumber(item.spend),
            gmv: asNumber(item.gmv),
            roi: asNumber(item.roi),
            status: item.status,
          })),
        };
      },
    },
    workflows: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<Workflow>>('/api/v1/workflows');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
      get: async (id: string, options?: MockRequestOptions) => {
        const data = await request<Workflow>('/api/v1/workflows/' + encodeURIComponent(id));
        if (options?.fail) throw new Error('Server API request failed');
        return data;
      },
      create: async (input) => {
        const data = await post<Workflow>('/api/v1/workflows', {
          type: input.type,
          productId: input.productId || undefined,
          videoId: input.videoId || undefined,
          campaignId: input.campaignId || undefined,
          steps: input.steps.map((step) => ({
            stepType: step.stepType,
            inputRefs: step.inputRefs ?? {},
            outputRefs: step.outputRefs ?? {},
          })),
        });
        if (input.fail) throw new Error('Server API request failed');
        return data;
      },
      start: async (id: string, options?: MockRequestOptions) => {
        const data = await post<Workflow>('/api/v1/workflows/' + encodeURIComponent(id) + '/start', {});
        if (options?.fail) throw new Error('Server API request failed');
        return data;
      },
      completeStep: async (id: string, input: { outputRefs?: Record<string, unknown> } & MockRequestOptions) => {
        const data = await post<Workflow>('/api/v1/workflow-steps/' + encodeURIComponent(id) + '/complete', { outputRefs: input.outputRefs ?? {} });
        if (input.fail) throw new Error('Server API request failed');
        return data;
      },
      failStep: async (id: string, input: { errorCode: string; errorMessage?: string } & MockRequestOptions) => {
        const data = await post<Workflow>('/api/v1/workflow-steps/' + encodeURIComponent(id) + '/fail', { errorCode: input.errorCode, errorMessage: input.errorMessage });
        if (input.fail) throw new Error('Server API request failed');
        return data;
      },
      skipStep: async (id: string, options?: MockRequestOptions) => {
        const data = await post<Workflow>('/api/v1/workflow-steps/' + encodeURIComponent(id) + '/skip', {});
        if (options?.fail) throw new Error('Server API request failed');
        return data;
      },
    },
    reviews: {
      summary: async (options?: MockRequestOptions) => {
        const record = await request<ServerReviewSummary>('/api/v1/reviews/summary');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return { categories: [], total: 0, generatedAt: new Date().toISOString() };
        if (Array.isArray(record)) {
          const categories = record.map((item) => ({ type: item.type, count: Number(item.count) }));
          return { categories, total: categories.reduce((sum, item) => sum + item.count, 0), generatedAt: new Date().toISOString() };
        }
        const categories = (record.categories ?? []).map((item) => ({ type: item.type, count: Number(item.count) }));
        return { categories, total: Number(record.total ?? categories.reduce((sum, item) => sum + item.count, 0)), generatedAt: record.generatedAt ?? new Date().toISOString() };
      },
      listVideos: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerVideoMaterial[] } | ServerVideoMaterial[]>('/api/v1/video-materials?reviewStatus=pending');
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapVideo);
      },
      approveVideo: async (id: string, options?: MockRequestOptions) => {
        const record = await post<ServerVideoMaterial>('/api/v1/video-materials/' + id + '/approve', {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapVideo(record);
      },
      rejectVideo: async (id: string, reason: string, options?: MockRequestOptions) => {
        const record = await post<ServerVideoMaterial>('/api/v1/video-materials/' + id + '/reject', { reason });
        if (options?.fail) throw new Error('Server API request failed');
        return mapVideo(record);
      },
      listCampaigns: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerCampaign[] } | ServerCampaign[]>('/api/v1/campaigns');
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.filter((item) => item.status === 'pending_review').map((item): CampaignSummary => ({
          id: item.id,
          productId: item.productId,
          videoId: item.videoId ?? '',
          status: item.status,
          budget: asNumber(item.dailyBudget),
        }));
      },
      approveCampaign: async (id: string, options?: MockRequestOptions) => {
        const record = await post<ServerCampaign>('/api/v1/campaigns/' + id + '/approve', {});
        if (options?.fail) throw new Error('Server API request failed');
        return { id: record.id, productId: record.productId, videoId: record.videoId ?? '', status: record.status, budget: asNumber(record.dailyBudget) };
      },
      rejectCampaign: async (id: string, reason: string, options?: MockRequestOptions) => {
        const record = await post<ServerCampaign>('/api/v1/campaigns/' + id + '/reject', { reason });
        if (options?.fail) throw new Error('Server API request failed');
        return { id: record.id, productId: record.productId, videoId: record.videoId ?? '', status: record.status, budget: asNumber(record.dailyBudget) };
      },
      listGenerations: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerGenerationTask[] } | ServerGenerationTask[]>('/api/v1/generation-tasks?statuses=queued,running,failed&page=1&pageSize=50');
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapGenerationTask);
      },
    },
    categories: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<Category>>('/api/v1/categories');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    channels: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<Channel>>('/api/v1/channels');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    creators: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<Creator>>('/api/v1/creators');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    orders: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<ServerOrder>>('/api/v1/orders');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapOrder);
      },
      refund: async (id: string, input: OrderRefundInput & MockRequestOptions) => {
        const record = await post<ServerOrder>(`/api/v1/orders/${id}/refund`, {
          status: input.status,
          refundAmount: input.refundAmount,
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapOrder(record);
      },
    },
    budgets: {
      list: async (options?: MockRequestOptions) => {
        const data = await request<ServerResourcePage<ServerCampaign>>('/api/v1/campaigns');
        const items = toResourceItems(data);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapBudgetFromCampaign);
      },
    },    platformConnections: {
      list: async (input?: PlatformConnectionListInput) => {
        const data = await request<ServerPlatformConnectionPage>(`/api/v1/platform-connections${toQueryString({
          page: String(input?.page ?? 1),
          pageSize: String(input?.pageSize ?? 20),
          status: input?.status,
          platformCode: input?.platformCode,
        })}`);
        const items = Array.isArray(data) ? data : (data.items ?? []);
        if (input?.fail) throw new Error('Server API request failed');
        if (input?.empty) return [];
        return items.map(mapPlatformConnection);
      },
      create: async (input: PlatformConnectionCreateInput) => {
        const record = await post<ServerPlatformConnection>('/api/v1/platform-connections', {
          platformCode: input.platformCode,
          displayName: input.displayName,
          metadata: input.metadata,
        });
        return mapPlatformConnection(record);
      },
      authorize: async (id: string) => {
        const record = await post<ServerPlatformConnection>(`/api/v1/platform-connections/${id}/authorize`, {});
        return mapPlatformConnection(record);
      },
      refreshAuthorized: async (id: string) => {
        const record = await post<ServerPlatformConnection>(`/api/v1/platform-connections/${id}/refresh-authorized`, {});
        return mapPlatformConnection(record);
      },
      revoke: async (id: string) => {
        const record = await post<ServerPlatformConnection>(`/api/v1/platform-connections/${id}/revoke`, {});
        return mapPlatformConnection(record);
      },
      sync: async (id: string) => {
        const record = await post<ServerPlatformConnectionSyncStatus>(`/api/v1/platform-connections/${id}/sync`, {});
        return mapPlatformConnectionSync(record);
      },
      syncMaterials: async (id: string) => {
        const record = await post<ServerPlatformConnectionSyncMaterials>(`/api/v1/platform-connections/${id}/sync-materials`, {});
        return mapPlatformConnectionSyncMaterials(record, id);
      },
      syncOrders: async (id: string) => {
        const record = await post<ServerPlatformConnectionOrderSync>(`/api/v1/platform-connections/${id}/orders/sync`, {});
        return {
          connectionId: record.connectionId,
          platformCode: record.platformCode,
          cursor: record.cursor ?? null,
          hasMore: record.hasMore === true,
          result: record.result,
        };
      },
      syncStatus: async (id: string) => {
        const record = await request<ServerPlatformConnectionSyncStatus>(`/api/v1/platform-connections/${id}/sync-status`);
        return mapPlatformConnectionSync(record);
      },

    },
    adAccounts: {
      list: async (input?: AdAccountListInput) => {
        const data = await request<ServerAdAccountPage>(`/api/v1/ad-accounts${toQueryString({
          page: input?.page,
          pageSize: input?.pageSize,
          platform: input?.platform,
          status: input?.status,
        })}`);
        const items = Array.isArray(data) ? data : (data.items ?? []);
        if (input?.fail) throw new Error('Server API request failed');
        if (input?.empty) {
          return { items: [], total: 0, pageInfo: { page: input?.page ?? 1, pageSize: input?.pageSize ?? 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false } };
        }
        return {
          items: items.map(mapAdAccount),
          total: Array.isArray(data) ? items.length : (data.total ?? items.length),
          pageInfo: Array.isArray(data)
            ? { page: input?.page ?? 1, pageSize: input?.pageSize ?? 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false }
            : {
                page: (data.pageInfo as { page: number }).page ?? input?.page ?? 1,
                pageSize: (data.pageInfo as { pageSize: number }).pageSize ?? input?.pageSize ?? 20,
                totalPages: (data.pageInfo as { totalPages: number }).totalPages ?? 1,
                hasNextPage: (data.pageInfo as { hasNextPage: boolean }).hasNextPage ?? false,
                hasPreviousPage: (data.pageInfo as { hasPreviousPage: boolean }).hasPreviousPage ?? false,
              },
        };
      },
      create: async (input: AdAccountCreateInput) => {
        const record = await post<ServerAdAccount>('/api/v1/ad-accounts', {
          platform: input.platform,
          externalAccountId: input.externalAccountId,
          displayName: input.displayName,
          metadata: input.metadata,
        });
        return mapAdAccount(record);
      },
      get: async (id: string) => {
        const record = await request<ServerAdAccount>(`/api/v1/ad-accounts/${id}`);
        return mapAdAccount(record);
      },
      update: async (id: string, input: AdAccountUpdateInput) => {
        const record = await patch<ServerAdAccount>(`/api/v1/ad-accounts/${id}`, {
          status: input.status,
          displayName: input.displayName,
          metadata: input.metadata,
        });
        return mapAdAccount(record);
      },
    },
    rbac: {
      roles: {
        list: async (options?: MockRequestOptions) => {
          const data = await request<{ items: RbacRole[] } | RbacRole[]>('/api/v1/roles');
          if (options?.fail) throw new Error('Server API request failed');
          if (options?.empty) return [];
          return toResourceItems(data).map(mapRbacRole);
        },
        create: async (input: RbacRoleCreateInput & MockRequestOptions) => {
          const record = await post<RbacRole>('/api/v1/roles', {
            code: input.code,
            name: input.name,
            scope: input.scope,
            status: input.status,
            isSystem: input.isSystem,
          });
          if (input.fail) throw new Error('Server API request failed');
          return mapRbacRole(record);
        },
      },
      roleBindings: {
        list: async (options?: MockRequestOptions) => {
          const data = await request<{ items: RbacRoleBinding[] } | RbacRoleBinding[]>('/api/v1/role-bindings');
          if (options?.fail) throw new Error('Server API request failed');
          if (options?.empty) return [];
          return toResourceItems(data).map(mapRbacRoleBinding);
        },
        create: async (input: RbacRoleBindingCreateInput & MockRequestOptions) => {
          const record = await post<RbacRoleBinding>('/api/v1/role-bindings', {
            workspaceId: input.workspaceId,
            membershipId: input.membershipId,
            roleId: input.roleId,
            resource: input.resource,
            resourceId: input.resourceId,
            actions: input.actions,
            expiresAt: input.expiresAt,
          });
          if (input.fail) throw new Error('Server API request failed');
          return mapRbacRoleBinding(record);
        },
      },
      auditLogs: {
        list: async (input?: RbacAuditLogListInput & MockRequestOptions) => {
          const data = await request<PaginatedResult<RbacAuditLog>>(`/api/v1/audit-logs${toQueryString({
            page: String(input?.page ?? 1),
            pageSize: String(input?.pageSize ?? 20),
            action: input?.action,
            resourceType: input?.resourceType,
            actorUserId: input?.actorUserId,
          })}`);
          if (input?.fail) throw new Error('Server API request failed');
          if (input?.empty) {
            return {
              items: [],
              total: 0,
              pageInfo: { page: input?.page ?? 1, pageSize: input?.pageSize ?? 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false },
            };
          }
          return {
            items: (data.items ?? []).map(mapRbacAuditLog),
            total: data.total,
            pageInfo: data.pageInfo,
          };
        },
      },
    },
  };
}

export const serverApi = createServerApi({
  baseUrl: apiBaseUrl,
});

import type { AppRole } from '@longdao/contracts';

export interface SessionState {
  id: string;
  email: string;
  displayName: string;
  workspaceId: string | null;
  role: AppRole | null;
}

export interface ServerAuth {
  login(email: string, password: string): Promise<SessionState>;
  register(input: { email: string; password: string; displayName?: string; workspaceName?: string }): Promise<SessionState>;
  logout(): Promise<void>;
  me(): Promise<SessionState | null>;
}

type AuthUserPayload = { id: string; email: string; displayName: string; workspaceId?: string | null; role?: string | null };

function toAppRole(input: unknown): AppRole | null {
  return input === 'brand_operator' || input === 'creator' || input === 'agency_operator' || input === 'platform_admin'
    ? input
    : null;
}

export function createServerAuth({ baseUrl, fetchImpl = fetch }: ServerApiOptions): ServerAuth {
  const root = baseUrl.replace(/\/$/, '');
  let csrfToken: string | null = null;
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const requestInit: RequestInit = { credentials: 'include', ...init };
    const method = (init?.method ?? 'GET').toUpperCase();
    if (csrfToken && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headers = new Headers(init?.headers);
      if (!headers.has('x-csrf-token')) headers.set('x-csrf-token', csrfToken);
      requestInit.headers = headers;
    }
    const response = await fetchImpl(`${root}${path}`, requestInit);
    const responseCsrfToken = response.headers?.get?.('x-csrf-token');
    if (responseCsrfToken) csrfToken = responseCsrfToken;
    let body: ApiEnvelope<T>;
    try {
      body = await response.json() as ApiEnvelope<T>;
    } catch {
      throw new Error(`API returned invalid JSON (${response.status})`);
    }
    if (!response.ok || body.error) throw new Error(body.error?.message ?? `API request failed (${response.status})`);
    return body.data as T;
  };
  const map = (data: AuthUserPayload): SessionState => ({
    id: data.id,
    email: data.email,
    displayName: data.displayName,
    workspaceId: data.workspaceId ?? null,
    role: toAppRole(data.role),
  });
  return {
    async login(email, password) {
      const data = await request<{ user: AuthUserPayload; workspaceId: string | null }>('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      // 登录接口已经返回当前用户，直接使用响应中的 user，避免浏览器 cookie 尚未及时写入时被 /me 的 401 阻断登录流程。
      return map({ ...data.user, workspaceId: data.workspaceId ?? data.user.workspaceId ?? null });
    },
    async register(input) {
      const data = await request<{ user: AuthUserPayload; workspaceId: string | null }>('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return map({ ...data.user, workspaceId: data.workspaceId ?? data.user.workspaceId ?? null });
    },
    async logout() {
      await request<{ loggedOut: boolean }>('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      csrfToken = null;
    },
    async me() {
      try {
        const data = await request<AuthUserPayload>('/api/auth/me');
        return map(data);
      } catch {
        return null;
      }
    },
  };
}

export const serverAuth = createServerAuth({
  baseUrl: apiBaseUrl,
});
