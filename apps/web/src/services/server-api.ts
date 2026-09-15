import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  CampaignSummary,
  DashboardSnapshot,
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
  FissionAsset,
  FissionInput,
  Product,
  ProductFilters,
  VideoFilters,
  VideoMaterial,
} from '../features/workspace/types';
import type {
  Budget,
  Category,
  Channel,
  Creator,
  Order,
  AttributionRecord,
  Workflow,
} from '@longdao/contracts';
import type { MockApi, MockRequestOptions } from './mock-api';

type ApiEnvelope<T> = { data: T; error: null | { code?: string; message?: string; details?: unknown }; requestId?: string };

export interface ServerApiOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

type ServerProduct = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  title: string;
  categoryPath: string[];
  metadata: Record<string, unknown>;
  status: string;
  createdAt: string;
  updatedAt: string;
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
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
};

type ServerCampaignStatus = 'draft' | 'pending_review' | 'approved' | 'active' | 'paused' | 'completed' | 'failed' | 'rejected';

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

type ServerGenerationTask = {
  id: string;
  workspaceId: string;
  type: string;
  status: string;
  progress: number;
  idempotencyKey: string;
  productId: string | null;
  videoId: string | null;
  parameters: unknown;
  createdAt: string;
  updatedAt: string;
};

type ServerAnalyticsReport = {
  summary: { gmv: number | string; orders: number | string; spend: number | string; roi: number | string; refundRate: number | string };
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

type ServerPlatformConnectionSyncStatus = {
  id?: string;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
  details?: unknown;
};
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
function queryString(filters: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value); });
  const result = params.toString();
  return result ? `?${result}` : '';
}

function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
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

function mapProduct(record: ServerProduct): Product {
  const meta = record.metadata ?? {};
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
  return {
    id: record.id,
    productId: record.productId ?? '',
    title: record.title,
    creatorName: record.creatorName ?? '未知达人',
    platform: record.platform ?? '未知平台',
    views: asNumber(record.views),
    conversionRate: asNumber(record.conversionRate),
    durationSeconds: asNumber(record.durationSeconds),
  };
}

function mapCampaignStatus(status: ServerCampaignStatus): Campaign['status'] {
  switch (status) {
    case 'rejected':
    case 'draft':
      return 'draft';
    case 'pending_review':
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
    views: 0,
    conversion: 0,
    roi: spend > 0 ? Number((gmv / spend).toFixed(3)) : 0,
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

export function createServerApi({ baseUrl, fetchImpl = fetch }: ServerApiOptions): MockApi {
  const root = baseUrl.replace(/\/$/, '');
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetchImpl(`${root}${path}`, { credentials: 'include', ...init });
    let body: ApiEnvelope<T>;
    try {
      body = await response.json() as ApiEnvelope<T>;
    } catch {
      throw new Error(`API returned invalid JSON (${response.status})`);
    }
    if (!response.ok || body.error) throw new Error(body.error?.message ?? `API request failed (${response.status})`);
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
    products: {
      list: async (filters: ProductFilters & MockRequestOptions) => {
        const data = await request<{ items: ServerProduct[] } | ServerProduct[]>(`/api/v1/products${queryString({
          categoryPath: filters.categoryPath.join(','), leaderboard: filters.leaderboard, period: filters.period,
          keyword: filters.keyword, priceRange: filters.priceRange,
        })}`);
        const items = Array.isArray(data) ? data : data.items;
        return items.map(mapProduct);
      },
    },
    videos: {
      list: async (filters: VideoFilters & MockRequestOptions) => {
        const data = await request<{ items: ServerVideoMaterial[] } | ServerVideoMaterial[]>(
          `/api/v1/video-materials${queryString({ keyword: filters.keyword, platform: filters.platform })}`,
        );
        const items = Array.isArray(data) ? data : data.items;
        return items.map(mapVideo);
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
      save: async (input: CampaignDraft & MockRequestOptions) => {
        const campaign = await post<ServerCampaign>('/api/v1/campaigns', {
          productId: input.productId,
          videoId: input.videoId || null,
          name: `${input.productId} · 智能投放`,
          dailyBudget: input.dailyBudget,
          targetRoi: input.targetRoi,
          startAt: input.start ? toIso(input.start, false) : undefined,
          endAt: input.end ? toIso(input.end, true) : undefined,
        });
        if (input.fail) throw new Error('Server API request failed');
        return mapCampaign(campaign, input.accountId);
      },
      launch: async (id: string, options?: MockRequestOptions) => {
        const current = await request<ServerCampaign>(`/api/v1/campaigns/${id}`);
        const run = (command: string) => post<ServerCampaign>(`/api/v1/campaigns/${id}/${command}`, {});
        let next = current;
        switch (current.status) {
          case 'draft':
          case 'rejected':
            await run('submit');
            await run('approve');
            next = await run('launch');
            break;
          case 'pending_review':
            await run('approve');
            next = await run('launch');
            break;
          case 'approved':
            next = await run('launch');
            break;
          case 'active':
            break;
          case 'paused':
            next = await run('resume');
            break;
          default:
            throw new Error(`Campaign in status '${current.status}' cannot be launched`);
        }
        if (options?.fail) throw new Error('Server API request failed');
        return mapCampaign(next);
      },
      list: async (options?: MockRequestOptions) => {
        const data = await request<{ items: ServerCampaign[] } | ServerCampaign[]>('/api/v1/campaigns');
        const items = Array.isArray(data) ? data : data.items;
        if (options?.fail) throw new Error('Server API request failed');
        if (options?.empty) return [];
        return items.map((item): CampaignSummary => ({
          id: item.id,
          productId: item.productId,
          videoId: item.videoId ?? '',
          status: mapCampaignStatus(item.status),
          budget: asNumber(item.dailyBudget),
        }));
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
    },
    generationTasks: {
      list: async (input?: GenerationTaskListInput) => {
        const params = new URLSearchParams();
        if (input?.status) params.set('status', input.status);
        params.set('page', String(input?.page ?? 1));
        params.set('pageSize', String(input?.pageSize ?? 20));
        const qs = params.toString();
        const data = await request<{ items: ServerGenerationTask[] } | ServerGenerationTask[]>(`/api/v1/generation-tasks?${qs}`);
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
    },
    prompts: {
      list: async (input?: PromptTemplateListInput & MockRequestOptions) => {
        const data = await request<{ items: PromptTemplate[] } | PromptTemplate[]>(`/api/v1/prompts${queryString({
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
          `/api/v1/analytics/report${queryString({ period, productId })}`,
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
          },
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
            `/api/v1/analytics/views${queryString({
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
        const data = await request<ServerPlatformConnectionPage>(`/api/v1/platform-connections${queryString({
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
      syncStatus: async (id: string) => {
        const record = await request<ServerPlatformConnectionSyncStatus>(`/api/v1/platform-connections/${id}/sync-status`);
        return mapPlatformConnectionSync(record);
      },
    },
  };
}

export const serverApi = createServerApi({
  baseUrl: import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:4000',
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
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetchImpl(`${root}${path}`, { credentials: 'include', ...init });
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
      const me = await request<AuthUserPayload>('/api/auth/me');
      return map({ ...me, workspaceId: data.workspaceId ?? me.workspaceId ?? null });
    },
    async logout() {
      await request<{ loggedOut: boolean }>('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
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
  baseUrl: import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:4000',
});
