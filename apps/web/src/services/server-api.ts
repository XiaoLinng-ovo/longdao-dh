import { generationBasis } from './generation-basis';
import { buyinHotVideos } from './buyin-hot-videos';
import { storageUploadError } from './storage-upload-error';
import { fetchApiJson } from './api-json';
import { associateVideosWithSelection, videoMatchesSelectedProducts, type SelectionVideoContext } from './product-video-matching';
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
  AiModelConnectionTestResult,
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
  VideoListOptions,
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
  PlatformAdminUser,
  PlatformAdminUserPage,
  PlatformAdminUserPageInput,
  PlatformAdminUserUpdateInput,
  PlatformAiConfig,
  PlatformAiCapability,
  PlatformAiCapabilityConfig,
  PlatformAiCapabilityInput,
  BuyinCollectionOverview,
  BuyinCollectionRun,
  BuyinCollectionSchedule,
  BuyinConnection,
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
import { confirmCreditQuote, type CreditQuote } from '../features/billing/quote-confirmation';
import type { BuyinBrowserLogin, BuyinBrowserLoginCommand } from '../features/workspace/types';

type ServerApi = Omit<MockApi, 'productSelection'> & {
  productSelection: MockApi['productSelection'] & {
    filterOptions(input?: MockRequestOptions & { industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions>;
  };
  admin: {
    users: {
      list(): Promise<PlatformAdminUser[]>;
      page?(input:PlatformAdminUserPageInput):Promise<PlatformAdminUserPage>;
      update(userId: string, input: PlatformAdminUserUpdateInput): Promise<PlatformAdminUser>;
    };
    aiConfig: {
      get(): Promise<PlatformAiConfig>;
      save(input: { baseUrl: string; apiKey?: string; model: string; enabled: boolean }): Promise<{ saved: boolean }>;
    };
    aiCapabilities: {
      list(): Promise<PlatformAiCapabilityConfig[]>;
      save(capability: PlatformAiCapability, input: PlatformAiCapabilityInput): Promise<{ saved: boolean; config: PlatformAiCapabilityConfig }>;
    };
  };
  buyinConnection: {
    get(): Promise<BuyinConnection>;
    authorize(): Promise<{ authorizationUrl: string; expiresInSeconds: number }>;
    verify(): Promise<BuyinConnection>;
    disconnect(): Promise<{ status: 'disconnected'; upstreamRevoked?: boolean }>;
  };
  buyinBrowserLogin: {
    get(): Promise<BuyinBrowserLogin>;
    start(): Promise<BuyinBrowserLogin>;
    command(id: string, command: BuyinBrowserLoginCommand): Promise<{ accepted: boolean }>;
    cancel(id: string): Promise<BuyinBrowserLogin>;
  };
  videoBrowserLogin: ServerApi['buyinBrowserLogin'];
  buyinVideoArchive: {
    get(): Promise<{enabled: boolean; worker: {online: boolean; state: string; detail: string}; counts: Record<string, number>; failed: Array<{sourceId: string; title: string; attempts: number; error: string}>}>;
    backfill(): Promise<{queued: number}>;
    retry(): Promise<{queued: number}>;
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
  emptyReason?: ProductSelectionPage['emptyReason'];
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
  ingestState?: VideoMaterial['ingestState'];
  workspaceId: string;
  productId: string | null;
  assetId: string | null;
  previewUrl?: string;
  coverUrl?: string;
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
  sourceUrl?: string | null;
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
  metadata?: Record<string, unknown> | null;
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
    productName?: string | null;
    videoTitle?: string | null;
    id: string;
    workspaceId: string;
    type: string;
    status: string;
    progress: number;
    progressInfo?: unknown;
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
    videoAttempt?: GenerationTask['videoAttempt'];
    videoConfigurationUpdated?: boolean;
    nativeShotsAvailable?: boolean;
    costAmount?: number | string | null;
    costCurrency?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    batchId?: string | null;
    batchItemId?: string | null;
    batchDeleted?: boolean;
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
  categories?: Array<{ type: 'video' | 'campaign' | 'generation'; count: number | string }>;
  pending?: Record<'video' | 'campaign' | 'generation', number | string>;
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
  resourceCenter?: {saved:boolean;ready:number;pending:number;missing:number;failed:number};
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
    metadata: { ...metadata, ...(asNullableNumber(record.rank) !== null ? { rank: asNullableNumber(record.rank) } : {}) },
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
  const scoring = (metadata.scoring ?? {}) as Record<string, unknown>;
  const rule = (metadata.selectionRule ?? {}) as Record<string, unknown>;
  const conversionBounds = metadata.conversionBounds as { low?: number } | null | undefined;
  return {
    id: record.id,
    assetId: record.assetId ?? undefined,
    ingestState: record.ingestState,
    originalSourceUrl: typeof metadata.originalSourceUrl === 'string' ? metadata.originalSourceUrl : typeof metadata.sourceUrl === 'string' ? metadata.sourceUrl : undefined,
    previewUrl: record.previewUrl,
    mediaValidated: metadata.mediaValidated === true,

    productId: record.productId ?? "",
    title: record.title,
    creatorName: record.creatorName ?? "未知达人",
    platform: record.platform ?? "未知平台",
    reviewStatus,
    generationTaskId: typeof metadata.generationTaskId === 'string' ? metadata.generationTaskId : undefined,
    mediaRendered: typeof metadata.mediaRendered === 'boolean' ? metadata.mediaRendered : undefined,
    score: record.score === null || record.score === undefined ? undefined : asNumber(record.score),
    scoreEstimated: Array.isArray(scoring.estimatedFields) && scoring.estimatedFields.length > 0,
    scoreMissingFields: Array.isArray(scoring.missingFields) ? scoring.missingFields.map(String) : [],
    settlementPerThousandPlays: typeof scoring.settlementPerThousandPlays === 'number' ? scoring.settlementPerThousandPlays : null,
    creatorFollowersScore: typeof scoring.creatorFollowersScore === 'number' ? scoring.creatorFollowersScore : null,
    settlementPerThousandPlaysScore: typeof scoring.settlementPerThousandPlaysScore === 'number' ? scoring.settlementPerThousandPlaysScore : null,
    conversionSortValue: metadata.collectionFormat === 'buyin-csv-v1' ? conversionBounds?.low ?? null : asNumber(record.conversionRate),
    selectionRuleStatus: typeof rule.status === 'string' ? rule.status : undefined,
    selectionRulePending: Array.isArray(rule.pending) ? rule.pending.map(String) : [],
    topFiveQualified: rule.topFiveQualified === true,
    copyrightStatus,
    copyrightHint: typeof record.copyrightHint === "string" && record.copyrightHint.trim() ? record.copyrightHint : undefined,
    sourceVideoId: metadata.collectionFormat === 'buyin-csv-v1' && typeof metadata.sourceVideoId === 'string' ? metadata.sourceVideoId : undefined,
    sourceUrl: typeof record.sourceUrl === 'string' && record.sourceUrl.trim()
      ? record.sourceUrl
      : typeof metadata.sourceUrl === 'string' && metadata.sourceUrl.trim() ? metadata.sourceUrl : undefined,
    scriptHooks,
    generationBasis: generationBasis(metadata),
    spokenScript: typeof metadata.spokenScript === "string" && metadata.spokenScript.trim() ? metadata.spokenScript : undefined,
    publishCopy: typeof metadata.publishCopy === "string" && metadata.publishCopy.trim() ? metadata.publishCopy : undefined,
    categoryPath: typeof metadata.categoryPath === 'string' ? metadata.categoryPath : undefined,
    productName: typeof metadata.productName === 'string' ? metadata.productName : undefined,
    productUrl: typeof metadata.productUrl === 'string' ? metadata.productUrl : undefined,
    videoRank: typeof metadata.videoRank === 'number' ? metadata.videoRank : undefined,
    collectionMethod: typeof metadata.collectionMethod === 'string' ? metadata.collectionMethod : undefined,
    downloadStatus: metadata.downloadStatus === 'link_only' || metadata.downloadStatus === 'downloaded' || metadata.downloadStatus === 'failed' ? metadata.downloadStatus : undefined,
    views: asNumber(record.views),
    conversionRate: asNumber(record.conversionRate),
    durationSeconds: asNumber(record.durationSeconds),
    coverUrl: record.coverUrl || (typeof metadata.coverUrl === 'string' ? metadata.coverUrl : undefined),
    conversionRateRaw: typeof metadata.conversionRateRaw === 'string' ? metadata.conversionRateRaw : undefined,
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
  const metadata = record.metadata ?? {};
  return {
    id: record.id,
    assetType: (record.assetType ?? 'video') as PlatformAsset['assetType'],
    mimeType: record.mimeType ?? '',
    byteSize: asNumber(record.byteSize),
    durationSeconds: asNumber(record.durationSeconds),
    status: record.status ?? 'ready',
    sourceAssetId: record.sourceAssetId ?? '',
    resourceCenterSaved: metadata.resourceCenterSaved === true,
    resourceCenterTitle: typeof metadata.resourceCenterTitle === 'string' ? metadata.resourceCenterTitle : undefined,
  };
}

function mapGenerationTask(record: ServerGenerationTask): GenerationTask {
  return {
    id: record.id,
    productName: record.productName ?? undefined,
    videoTitle: record.videoTitle ?? undefined,
    type: record.type,
    status: record.status,
    progress: asNumber(record.progress),
    progressInfo: record.progressInfo,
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
    videoAttempt: record.videoAttempt,
    videoConfigurationUpdated: record.videoConfigurationUpdated,
    nativeShotsAvailable: record.nativeShotsAvailable,
    costAmount: record.costAmount == null ? undefined : asNumber(record.costAmount),
    costCurrency: record.costCurrency ?? undefined,
    errorCode: record.errorCode ?? undefined,
    errorMessage: record.errorMessage ?? undefined,
    batchId: record.batchId ?? undefined,
    batchItemId: record.batchItemId ?? undefined,
    batchDeleted: record.batchDeleted,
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
  const mediaUrl = (url?: string | null) => url?.startsWith('/api/') ? root + url : url;
  const mapMaterial = (record: ServerVideoMaterial) => {
    const metadata = record.metadata && typeof record.metadata === 'object' ? record.metadata as Record<string, unknown> : {};
    const storedCoverId = metadata.coverAssetId;
    const hasCover = Boolean(record.coverUrl || metadata.coverUrl
      || (typeof storedCoverId === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(storedCoverId)));
    const cover = hasCover ? '/api/v1/video-materials/' + encodeURIComponent(record.id) + '/cover' : undefined;
    return mapVideo({ ...record, sourceUrl: mediaUrl(record.sourceUrl), previewUrl: mediaUrl(record.previewUrl) ?? undefined,
      coverUrl: typeof cover === 'string' ? mediaUrl(cover) ?? undefined : undefined });
  };
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const workspaceId = getWorkspaceId?.();
    const headers = new Headers(init?.headers);
    if (workspaceId && !headers.has("x-workspace-id")) headers.set("x-workspace-id", workspaceId);
    const requestInit: RequestInit = workspaceId ? { ...init, headers } : init ?? {};
    const { response, body } = await fetchApiJson<ApiEnvelope<T>>(`${root}${path}`, { credentials: "include", ...requestInit }, fetchImpl);
    if (!response.ok || body.error) throw new ServerApiError(body.error?.message ?? `API request failed (${response.status})`, body.error?.code, response.status);
    return body.data;
  };

  const listAll = async <T>(path: string): Promise<T[]> => {
    const items: T[] = [];
    for (let page = 1; ; page += 1) {
      const data = await request<{ items: T[]; total?: number; pageInfo?: { hasNextPage?: boolean } } | T[]>(
        `${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=100`,
      );
      const batch = Array.isArray(data) ? data : data.items;
      items.push(...batch);
      if (Array.isArray(data) || !batch.length || !(data.pageInfo?.hasNextPage ?? (items.length < (data.total ?? items.length)))) return items;
    }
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

  const remove = <T>(path: string): Promise<T> => request<T>(path, { method: 'DELETE' });

  const createBilledGeneration = async (body: Record<string, unknown>): Promise<ServerGenerationTask> => {
    try { return await post<ServerGenerationTask>('/api/v1/generation-tasks', body); }
    catch (error) {
      if (!(error instanceof ServerApiError) || error.code !== 'BILLING_QUOTE_REQUIRED') throw error;
      const { type, parameters, productId, videoId, inputAssetId, provider, model, promptVersion } = body;
      const quote = await post<CreditQuote>('/api/v1/billing/quotes', { type, parameters, productId, videoId, inputAssetId, provider, model, promptVersion });
      if (!await confirmCreditQuote(quote)) throw new ServerApiError('已取消本次生成', 'BILLING_QUOTE_CANCELLED');
      return post<ServerGenerationTask>('/api/v1/generation-tasks', { ...body, quoteId: quote.id });
    }
  };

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
        let page = filters.page ?? 1;
        const products: Product[] = [];
        do {
        const data = await request<{ items: ServerProduct[]; total?: number; pageInfo?: { hasNextPage?: boolean } } | ServerProduct[]>(`/api/v1/products${toQueryString({
          categoryPath: filters.categoryPath,
          leaderboard: filters.leaderboard === 'rank' ? undefined : filters.leaderboard,
          period: filters.period === '全部周期' ? undefined : filters.period,
          keyword: filters.keyword,
          priceRange: filters.priceRange === '全部GMV' ? undefined : filters.priceRange,
          page,
          pageSize: filters.pageSize ?? 100,
        })}`);
        const items = Array.isArray(data) ? data : data.items;
        products.push(...items.map(mapProduct));
        if (filters.page !== undefined || Array.isArray(data) || !items.length || !(data.pageInfo?.hasNextPage ?? (products.length < (data.total ?? products.length)))) break;
        page += 1;
        } while (true);
        return products;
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
          selectionMode: input.selectionMode,
          industry,
          category: input.category,
          subcategory: input.subcategory,
          leafCategory: input.leafCategory,
          categoryPath,
          leaderboard: input.leaderboard,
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
          emptyReason: payload.emptyReason,
          syncedAt: payload.syncedAt,
        } satisfies ProductSelectionPage;
      },
    },
    buyinBrowserLogin: {
      get: () => request<BuyinBrowserLogin>('/api/v1/buyin-browser-login'),
      start: () => post<BuyinBrowserLogin>('/api/v1/buyin-browser-login', {}),
      command: (id, command) => post<{ accepted: boolean }>('/api/v1/buyin-browser-login/command', { id, ...command }),
      cancel: id => del<BuyinBrowserLogin>(`/api/v1/buyin-browser-login?id=${encodeURIComponent(id)}`),
    },
    videoBrowserLogin: {
      get: () => request<BuyinBrowserLogin>('/api/v1/video-browser-login'),
      start: () => post<BuyinBrowserLogin>('/api/v1/video-browser-login', {}),
      command: (id, command) => post<{ accepted: boolean }>('/api/v1/video-browser-login/command', { id, ...command }),
      cancel: id => del<BuyinBrowserLogin>(`/api/v1/video-browser-login?id=${encodeURIComponent(id)}`),
    },
    buyinVideoArchive: {
      get: () => request('/api/v1/buyin-video-archive'),
      backfill: () => post('/api/v1/buyin-video-archive/backfill', {}),
      retry: () => post('/api/v1/buyin-video-archive/retry', {}),
    },
    buyinCollections: {
      categories: async () => (await request<{ items: Array<{ id: string; name: string; industryId: string; industryName: string }> }>('/api/v1/buyin-collections/categories')).items,
      cancel: (runId) => post<BuyinCollectionRun>(`/api/v1/buyin-collections/runs/${runId}/cancel`, {}),
      status: () => request<BuyinCollectionOverview>('/api/v1/buyin-collections/status'),
      runs: async () => (await request<{ items: BuyinCollectionRun[] }>('/api/v1/buyin-collections/runs')).items,
      start: (input) => post<BuyinCollectionRun>('/api/v1/buyin-collections/runs', input ?? {}),
      pause: (runId) => post<BuyinCollectionRun>(`/api/v1/buyin-collections/runs/${runId}/pause`, {}),
      resume: (runId) => post<BuyinCollectionRun>(`/api/v1/buyin-collections/runs/${runId}/resume`, {}),
      saveSchedule: (input) => put<BuyinCollectionSchedule>('/api/v1/buyin-collections/schedule', input),
    },
    buyinConnection: {
      get: () => request<BuyinConnection>('/api/v1/buyin-connection'),
      authorize: () => post<{ authorizationUrl: string; expiresInSeconds: number }>('/api/v1/buyin-connection/authorize', {}),
      verify: () => post<BuyinConnection>('/api/v1/buyin-connection/verify', {}),
      disconnect: () => remove<{ status: 'disconnected'; upstreamRevoked?: boolean }>('/api/v1/buyin-connection'),
    },
    videos: {
      getFissionSource: async (videoId, selectedProductIds) => {
        const imported = buyinHotVideos.find((video) => video.id === videoId);
        const material = imported ?? (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(videoId)
          ? mapMaterial(await request<ServerVideoMaterial>(`/api/v1/video-materials/${videoId}`)) : undefined);
        if (!material) throw new Error('所选源素材已不存在或无法读取，请重新选择视频');
        if (!selectedProductIds.length) return { material };
        const ids = selectedProductIds.length ? selectedProductIds : [material.productId];
        const contexts = (await post<{ products: SelectionVideoContext[] }>('/api/v1/video-materials/selection-context', { productIds: ids })).products;
        const associated = associateVideosWithSelection([material], contexts, [...buyinHotVideos, material])[0];
        const product = contexts.find((context) => associated?.matchedProductIds?.includes(context.selectedId));
        if (!associated || !product) throw new Error('源视频与当前选品商品没有可靠关联，请返回短视频筛选重新选择');
        return { material: associated, productId: product.productId };
      },
      list: async (filters: VideoFilters & VideoListOptions & MockRequestOptions & { page?: number; pageSize?: number }) => {
        filters.signal?.throwIfAborted();
        const selectedIds = filters.productIds ?? [];
        // Imported selection IDs are hashes, not the source product IDs used by the manifest.
        const needsContext = selectedIds.some((id) => id.startsWith('doubao-baiying:') || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id));
        const contexts = needsContext ? (await request<{ products: SelectionVideoContext[] }>(
          '/api/v1/video-materials/selection-context',
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productIds: selectedIds }), signal: filters.signal },
        )).products : [];
        if (needsContext && contexts.length !== new Set(selectedIds).size) throw new Error('商品关联信息未完整加载，请重试。');
        const keyword = (filters.keyword ?? '').trim().toLocaleLowerCase();
        const relatedImports = needsContext ? associateVideosWithSelection(buyinHotVideos, contexts) :
          buyinHotVideos.filter((video) => !selectedIds.length || videoMatchesSelectedProducts(video, selectedIds));
        const importedItems = relatedImports.filter((video) => {
          if (filters.reviewStatus && video.reviewStatus !== filters.reviewStatus) return false;
          if (keyword && !`${video.title} ${video.creatorName} ${video.productName ?? ''}`.toLocaleLowerCase().includes(keyword)) return false;
          if (filters.platform && filters.platform !== '全部平台' && video.platform !== filters.platform) return false;
          if (filters.creatorLevel && filters.creatorLevel !== '全部达人' &&
            !(filters.creatorLevel === '头部达人' ? video.views >= 1000000 :
              filters.creatorLevel === '腰部达人' ? video.views >= 100000 && video.views < 1000000 : video.views < 100000)) return false;

          if (filters.period && filters.period !== '全部周期') {
            const publishedAt = (video as VideoMaterial & { publishedAt?: string }).publishedAt;
            const published = publishedAt ? new Date(publishedAt).getTime() : Number.NaN;
            const periodDays = filters.period === '近7天' ? 7 : filters.period === '近30天' ? 30 : 0;
            if (!periodDays || !Number.isFinite(published) || published > Date.now() || published < Date.now() - periodDays * 86400000) return false;
          }

          if (filters.duration && filters.duration !== '全部时长') {
            const seconds = video.durationSeconds;
            if (!(seconds > 0)) return false;
            if (filters.duration === '15秒以内' && seconds > 15) return false;
            if (filters.duration === '15-30秒' && !(seconds > 15 && seconds <= 30)) return false;
            if (filters.duration === '30-60秒' && !(seconds > 30 && seconds <= 60)) return false;
            if (filters.duration === '60秒以上' && seconds <= 60) return false;
          }
          return true;
        });

        let serverItems: VideoMaterial[] = [];
        let includeLegacyCatalogue = true;
        const combine = (items: VideoMaterial[]) => {
          const combined = new Map<string, VideoMaterial>();
          for (const video of items) {
            const key = video.originalSourceUrl || video.sourceUrl || video.id;
            const previous = combined.get(key);
            combined.set(key, previous ? { ...previous, matchedProductIds: [...new Set([...(previous.matchedProductIds ?? []), ...(video.matchedProductIds ?? [])])] } : video);
          }
          return [...combined.values()].sort((a, b) => {
            const left = filters.sort === 'views' ? a.views : filters.sort === 'conversion' ? a.conversionSortValue : a.score;
            const right = filters.sort === 'views' ? b.views : filters.sort === 'conversion' ? b.conversionSortValue : b.score;
            if (left != null && right != null && left !== right) return right - left;
            if (left == null && right != null) return 1;
            if (left != null && right == null) return -1;
            return a.id.localeCompare(b.id);
          });
        };
        // Require the workspace policy before merging the legacy catalogue.
        // Bound URL size, and fetch every server page for each group of selected products.
        const resolvedIds = needsContext ? [...new Set(contexts.map((product) => product.productId))] : selectedIds;
        const groups = needsContext ? Array.from({ length: Math.ceil(resolvedIds.length / 100) }, (_, index) => resolvedIds.slice(index * 100, index * 100 + 100)) : [resolvedIds];
        for (const productIds of groups) {
          let page = filters.page ?? 1;
          let hasNextPage = false;
          do {
            filters.signal?.throwIfAborted();
            const data = await request<{ items: ServerVideoMaterial[]; includeLegacyCatalogue?: boolean; pageInfo?: { hasNextPage?: boolean; totalPages?: number } } | ServerVideoMaterial[]>(
              `/api/v1/video-materials${toQueryString({
                keyword: filters.keyword,
                platform: filters.platform === '全部平台' ? undefined : filters.platform,
                sort: filters.sort === 'rank' ? undefined : filters.sort,
                duration: filters.duration === '全部时长' ? undefined : filters.duration,
                period: filters.period === '全部周期' ? undefined : filters.period,
                creatorLevel: filters.creatorLevel === '全部达人' ? undefined : filters.creatorLevel,
                reviewStatus: filters.reviewStatus,
                productIds: productIds.length ? productIds : undefined,
                page,
                pageSize: filters.pageSize ?? 100,
              })}`,
              { signal: filters.signal },
            );
            filters.signal?.throwIfAborted();
            const items = (Array.isArray(data) ? data : data.items).map(mapMaterial);
            if (!Array.isArray(data) && data.includeLegacyCatalogue === false) includeLegacyCatalogue = false;
            serverItems.push(...(needsContext ? associateVideosWithSelection(items, contexts, buyinHotVideos) : items));
            filters.onProgress?.(combine(serverItems));
            hasNextPage = !filters.page && !Array.isArray(data) && Boolean(data.pageInfo?.hasNextPage);
            if (hasNextPage && items.length === 0) throw new Error('视频分页信息异常，请重试。');
            page += 1;
          } while (hasNextPage);
        }

        return combine([...serverItems, ...(includeLegacyCatalogue ? importedItems : [])]);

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
        const task = await createBilledGeneration({
          type: 'batch-fission',
          idempotencyKey: newIdempotencyKey(),
          productId: input.productId || undefined,
          videoId: input.videoId || undefined,
          parameters: { count: input.count, analysis: input.analysis, ...(input.recreationSessionId ? { recreationSessionId: input.recreationSessionId } : {}), ...(input.renderMode ? { renderMode: input.renderMode, analysisTaskId: input.analysisTaskId, storyboardTaskId: input.storyboardTaskId } : {}) },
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
        const data = options?.page === undefined ? await listAll<ServerCampaign>(`/api/v1/campaigns${toQueryString({ status: options?.status })}`) : await request<{ items: ServerCampaign[] } | ServerCampaign[]>(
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
            name: item.name,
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
        const items = await listAll<ServerOrder>(`/api/v1/campaigns/${id}/orders`);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapOrder);
      },
      attributions: async (id: string, options?: MockRequestOptions) => {
        const items = await listAll<AttributionRecord>(`/api/v1/campaigns/${id}/attributions`);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    assets: {
      list: async (options?: MockRequestOptions) => {
        const items = await listAll<ServerAsset>('/api/v1/assets');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapAsset);
      },
      uploadUrl: async (input) => {
        const record = await post<PlatformAssetUploadUrl & { signedUrl?: string; url?: string; expiresAt?: string }>('/api/v1/assets/upload-url', {
          assetType: input.assetType,
          mimeType: input.mimeType,
          objectKey: input.objectKey,
        });
        return {
          uploadUrl: record.url ?? record.signedUrl ?? record.uploadUrl,
          expiresInSeconds: record.expiresAt ? Math.max(0, Math.floor((Date.parse(record.expiresAt) - Date.now()) / 1000)) : record.expiresInSeconds ?? 900,
          objectKey: record.objectKey,
          method: record.method ?? 'PUT',
          headers: record.headers,
        };
      },
      uploadVideo: async (file, productId, title, metadata) => {
        if (!file.size || file.type !== 'video/mp4') throw new Error('请选择非空 MP4 视频文件');
        if (!title.trim()) throw new Error('请填写素材标题');
        const signed = await post<{ url: string; provider: string; bucket: string; objectKey: string }>('/api/v1/assets/upload-url', {
          assetType: 'video', mimeType: file.type, objectKey: `uploads/${crypto.randomUUID()}.mp4`,
        });
        const uploaded = await fetchImpl(signed.url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
        if (!uploaded.ok) throw await storageUploadError(uploaded);
        const asset = await post<ServerAsset>('/api/v1/assets', {
          storageProvider: signed.provider, bucket: signed.bucket, objectKey: signed.objectKey,
          assetType: 'video', mimeType: file.type, byteSize: file.size,
        });
        const material = await post<ServerVideoMaterial>('/api/v1/video-materials', {
          assetId: asset.id, ...(productId ? { productId } : {}), title: title.trim(), sourcePlatform: '本地上传', metadata,
        });
        return mapMaterial(material);
      },
      updateStatus: async (id, input) => {
        const record = await patch<ServerAsset>('/api/v1/assets/' + id + '/status', { status: input.status });
        return mapAsset(record);
      },
    },
    generationTasks: {
      create: async (input: GenerationTaskCreateInput & MockRequestOptions) => {
        const record = await createBilledGeneration({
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
        return items.map(record => {
          const version = mapGenerationVersion(record);
          const evidence = version.parameters.analysisEvidence;
          if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) {
            const details = evidence as Record<string, unknown>;
            if (Array.isArray(details.frames)) version.parameters = { ...version.parameters, analysisEvidence: {
              ...details, frames: details.frames.map(frame => {
                if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return frame;
                const item = frame as Record<string, unknown>;
                return { ...item, url: typeof item.url === 'string' ? mediaUrl(item.url) : item.url };
              }),
            } };
          }
          return version;
        });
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
      testConnection: async (id: string, options?: MockRequestOptions) => {
        const record = await post<AiModelConnectionTestResult>(
          `/api/v1/ai-model-configs/${encodeURIComponent(id)}/test-connection`,
          {},
        );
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
      export: async (period: string, options?: MockRequestOptions & { productId?: string }) => {
        if (options?.fail) throw new Error('Server API request failed');
        const days = period === '30d' ? '30d' : '7d';
        const workspaceId = getWorkspaceId?.();
        const response = await fetchImpl(`${root}/api/v1/analytics/export${toQueryString({ period: days, productId: options?.productId })}`, { credentials: 'include', ...(workspaceId ? { headers: { 'x-workspace-id': workspaceId } } : {}) });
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
          let config = input.config;
          if (typeof config.productId === 'string' && config.productId) {
            const resolved = await post<{ products: SelectionVideoContext[] }>('/api/v1/video-materials/selection-context', { productIds: [config.productId] });
            const productId = resolved.products[0]?.productId;
            if (!productId) throw new Error('保存视图的商品关联失败');
            config = { ...config, productId };
          }
          const record = await post<ServerAnalyticsView>('/api/v1/analytics/views', {
            name: input.name,
            viewType: input.viewType,
            config,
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
        const [overview, productPage, campaignPage] = await Promise.all([
          request<ServerAnalyticsOverview>('/api/v1/analytics/overview'),
          request<ServerProductPage>('/api/v1/products?page=1&pageSize=1'),
          request<ServerCampaignPage>('/api/v1/campaigns?page=1&pageSize=100'),
        ]);
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0, productCount: 0, activeCampaignCount: 0, pendingMaterialCount: 0 };
        const campaignItems = Array.isArray(campaignPage) ? campaignPage : (campaignPage.items ?? []);
        const productItems = Array.isArray(productPage) ? productPage : (productPage.items ?? []);
        return {
          gmv: asNumber(overview.metrics?.gmv?.value),
          orders: 0,
          spend: asNumber(overview.metrics?.spend?.value),
          roi: asNumber(overview.metrics?.roi?.value),
          refundRate: 0,
          productCount: Number(Array.isArray(productPage) ? productPage.length : (productPage.total ?? productItems.length)),
          activeCampaignCount: campaignItems.filter((item) => item.status === 'active').length,
          pendingMaterialCount: 0,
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
        const items = await listAll<Workflow>('/api/v1/workflows');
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
          const categories = record.filter((item) => item.type === 'campaign').map((item) => ({ type: item.type, count: Number(item.count) }));
          return { categories, total: categories.reduce((sum, item) => sum + item.count, 0), generatedAt: new Date().toISOString() };
        }
        const categories = (record.categories ?? (record.pending
          ? (['video', 'campaign', 'generation'] as const).map((type) => ({ type, count: record.pending![type] }))
          : [])).filter((item) => item.type === 'campaign').map((item) => ({ type: item.type, count: Number(item.count) }));
        return { categories, total: categories.reduce((sum, item) => sum + item.count, 0), generatedAt: record.generatedAt ?? new Date().toISOString() };
      },
      listVideos: async (options?: MockRequestOptions) => {
        if (options?.fail) throw new Error('Server API request failed');
        return [];
      },
      approveVideo: async (id: string, options?: MockRequestOptions) => {
        const record = await post<ServerVideoMaterial>('/api/v1/video-materials/' + id + '/approve', {});
        if (options?.fail) throw new Error('Server API request failed');
        return mapMaterial(record);
      },
      rejectVideo: async (id: string, reason: string, options?: MockRequestOptions) => {
        const record = await post<ServerVideoMaterial>('/api/v1/video-materials/' + id + '/reject', { reason });
        if (options?.fail) throw new Error('Server API request failed');
        return mapMaterial(record);
      },
      listCampaigns: async (options?: MockRequestOptions) => {
        const items = await listAll<ServerCampaign>('/api/v1/campaigns?status=pending_review');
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
        const items = await listAll<ServerGenerationTask>('/api/v1/generation-tasks?statuses=queued,running,failed');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map(mapGenerationTask);
      },
    },
    categories: {
      list: async (options?: MockRequestOptions) => {
        const items = await listAll<Category>('/api/v1/categories');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    channels: {
      list: async (options?: MockRequestOptions) => {
        const items = await listAll<Channel>('/api/v1/channels');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    creators: {
      list: async (options?: MockRequestOptions) => {
        const items = await listAll<Creator>('/api/v1/creators');
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items;
      },
    },
    orders: {
      list: async (options?: MockRequestOptions) => {
        const items = await listAll<ServerOrder>('/api/v1/orders');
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
        const items = await listAll<ServerCampaign>('/api/v1/campaigns');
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
    admin: {
      users: {
        page: input => request<PlatformAdminUserPage>('/api/v1/admin/users?'+new URLSearchParams(Object.entries(input).map(([key,value])=>[key,String(value)]))),
        list: async () => {
          const data = await request<{ items: PlatformAdminUser[] }>('/api/v1/admin/users');
          return data.items ?? [];
        },
        update: (userId, input) => patch<PlatformAdminUser>(`/api/v1/admin/users/${userId}`, input),
      },
      aiConfig: {
        get: () => request<PlatformAiConfig>('/api/v1/admin/ai-config'),
        save: (input) => put<{ saved: boolean }>('/api/v1/admin/ai-config', input),
      },
      aiCapabilities: {
        list: async () => (await request<{ items: PlatformAiCapabilityConfig[] }>('/api/v1/admin/ai-capabilities')).items,
        save: (capability, input) => put<{ saved: boolean; config: PlatformAiCapabilityConfig }>(`/api/v1/admin/ai-capabilities/${capability}`, input),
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

export { createServerAuth, serverAuth } from './server-auth';
export type { ServerAuth, SessionState } from './server-auth';
