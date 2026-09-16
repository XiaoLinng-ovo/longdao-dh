import type {
  AnalyticsQuery,
  AnalyticsReport,
  CampaignSummary,
  DashboardSnapshot,
  FinanceReport,
  GenerationTask,
  GenerationTaskListInput,
  Product,
  ProductFilters,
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
  VideoFilters,
  VideoMaterial,
  RbacRole,
  RbacRoleCreateInput,
  RbacRoleBinding,
  RbacRoleBindingCreateInput,
  RbacAuditLog,
  RbacAuditLogListInput,
} from '../../features/workspace/types';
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
import { apiClient as defaultApiClient, apiMode as defaultApiMode, type ApiMode } from '../api-client';
import type { MockApi, MockRequestOptions } from '../mock-api';
import { createMockApi } from '../mock-api';
import { createServerApi } from '../server-api';
import { createHttpClient, type HttpClient } from './http-client';

const DEFAULT_BASE_URL = 'http://127.0.0.1:4000';

export const defaultProductFilters: ProductFilters = {
  categoryPath: [],
  leaderboard: 'rank',
  period: '30d',
  keyword: '',
  priceRange: '全部GMV',
};

export const defaultVideoFilters: VideoFilters = {
  keyword: '',
  platform: '全部平台',
  sort: 'rank',
  favoriteOnly: false,
  creatorLevel: '全部达人',
  duration: '全部时长',
};

export const defaultAnalyticsQuery: AnalyticsQuery = {
  productId: '',
  period: '30d',
};

export interface PlatformDataResourceMap {
  products: {
    list(input?: Partial<ProductFilters>): Promise<Product[]>;
  };
  videoMaterials: {
    list(input?: Partial<VideoFilters>): Promise<VideoMaterial[]>;
  };
  campaigns: {
    list(options?: MockRequestOptions): Promise<CampaignSummary[]>;
    orders(id: string, options?: MockRequestOptions): Promise<Order[]>;
    attributions(id: string, options?: MockRequestOptions): Promise<AttributionRecord[]>;
  };
  generationTasks: {
    list(input?: GenerationTaskListInput): Promise<GenerationTask[]>;
    get(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    cancel(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    retry(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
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
    get(input?: Partial<AnalyticsQuery>): Promise<AnalyticsReport>;
    campaignPerformance(options?: MockRequestOptions): Promise<CampaignPerformanceReport>;
    export(period: string, options?: MockRequestOptions): Promise<string>;
    aiCost(options?: MockRequestOptions): Promise<AiCostReport>;
    views: {
      list(input?: AnalyticsViewListInput & MockRequestOptions): Promise<AnalyticsView[]>;
      get(id: string, options?: MockRequestOptions): Promise<AnalyticsView>;
      save(input: AnalyticsViewCreateInput & MockRequestOptions): Promise<AnalyticsView>;
      update(id: string, input: AnalyticsViewUpdateInput & MockRequestOptions): Promise<AnalyticsView>;
      remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
    };
  };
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
  finance: {
    get(options?: MockRequestOptions): Promise<FinanceReport>;
  };
  workflows: {
    list(options?: MockRequestOptions): Promise<Workflow[]>;
  };
  reviews: {
    summary(options?: MockRequestOptions): Promise<ReviewSummary>;
  };
  categories: {
    list(options?: MockRequestOptions): Promise<Category[]>;
  };
  channels: {
    list(options?: MockRequestOptions): Promise<Channel[]>;
  };
  creators: {
    list(options?: MockRequestOptions): Promise<Creator[]>;
  };
  orders: {
    list(options?: MockRequestOptions): Promise<Order[]>;
    refund(id: string, input: OrderRefundInput & MockRequestOptions): Promise<Order>;
  };
  budgets: {
    list(options?: MockRequestOptions): Promise<Budget[]>;
  };
  rbac: {
    roles: {
      list(): Promise<RbacRole[]>;
      create(input: RbacRoleCreateInput): Promise<RbacRole>;
    };
    roleBindings: {
      list(): Promise<RbacRoleBinding[]>;
      create(input: RbacRoleBindingCreateInput): Promise<RbacRoleBinding>;
    };
    auditLogs: {
      list(input?: RbacAuditLogListInput): Promise<PaginatedResult<RbacAuditLog>>;
    };
  };
}

export type PlatformDataClient = PlatformDataResourceMap & {
  dashboard: {
    get(options?: MockRequestOptions): Promise<DashboardSnapshot>;
  };
};

export interface PlatformDataClientOptions {
  apiMode?: ApiMode;
  baseUrl?: string;
  apiClient?: MockApi;
  fetchImpl?: typeof fetch;
  httpClient?: HttpClient;
}

function resolveLegacyApi(options: PlatformDataClientOptions, mode: ApiMode, baseUrl: string, fetchImpl: typeof fetch): MockApi {
  if (options.apiClient) return options.apiClient;
  if (mode === 'server') {
    return createServerApi({
      baseUrl,
      fetchImpl: options.fetchImpl ?? fetchImpl,
    });
  }
  return createMockApi();
}

export function createPlatformDataClient(options: PlatformDataClientOptions = {}): PlatformDataClient {
  const mode = options.apiMode ?? defaultApiMode;
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const httpClient = options.httpClient ?? createHttpClient({ baseUrl, fetchImpl });
  const api = resolveLegacyApi(options, mode, baseUrl, fetchImpl);

  return {
    dashboard: {
      get: (requestOptions) => api.dashboard.get(requestOptions),
    },
    products: {
      list: (input) => api.products.list({ ...defaultProductFilters, ...input }),
    },
    videoMaterials: {
      list: (input) => api.videos.list({ ...defaultVideoFilters, ...input }),
    },
    campaigns: {
      list: (requestOptions) => api.campaigns.list(requestOptions),
      orders: (id, options) => api.campaigns.orders(id, options),
      attributions: (id, options) => api.campaigns.attributions(id, options),
    },
    generationTasks: {
      list: (input) => api.generationTasks.list(input),
      get: (id, options) => api.generationTasks.get(id, options),
      cancel: (id, options) => api.generationTasks.cancel(id, options),
      retry: (id, options) => api.generationTasks.retry(id, options),
    },
    prompts: {
      list: (input) => api.prompts.list(input),
      get: (id, options) => api.prompts.get(id, options),
      create: (input) => api.prompts.create(input),
      update: (id, input) => api.prompts.update(id, input),
      createVersion: (id, input) => api.prompts.createVersion(id, input),
      remove: (id, options) => api.prompts.remove(id, options),
    },
    analytics: {
      get: (input) => api.analytics.get({ ...defaultAnalyticsQuery, ...input }),
      campaignPerformance: (options) => api.analytics.campaignPerformance(options),
      export: (period, options) => api.analytics.export(period, options),
      aiCost: (options) => api.analytics.aiCost(options),
      views: {
        list: (input) => api.analytics.views.list(input),
        get: (id, options) => api.analytics.views.get(id, options),
        save: (input) => api.analytics.views.save(input),
        update: (id, input) => api.analytics.views.update(id, input),
        remove: (id, options) => api.analytics.views.remove(id, options),
      },
    },
    finance: {
      get: (requestOptions) => api.finance.get(requestOptions),
    },
    platformConnections: {
      list: (input) => api.platformConnections.list(input),
      create: (input) => api.platformConnections.create(input),
      authorize: (id, options) => api.platformConnections.authorize(id, options),
      refreshAuthorized: (id, options) => api.platformConnections.refreshAuthorized(id, options),
      revoke: (id, options) => api.platformConnections.revoke(id, options),
      sync: (id, options) => api.platformConnections.sync(id, options),
      syncMaterials: (id, options) => api.platformConnections.syncMaterials(id, options),
      syncStatus: (id, options) => api.platformConnections.syncStatus(id, options),
    },
    workflows: {
      list: (requestOptions) => api.workflows.list(requestOptions),
    },
    reviews: {
      summary: (requestOptions) => api.reviews.summary(requestOptions),
    },
    categories: {
      list: (requestOptions) => api.categories.list(requestOptions),
    },
    channels: {
      list: (requestOptions) => api.channels.list(requestOptions),
    },
    creators: {
      list: (requestOptions) => api.creators.list(requestOptions),
    },
    orders: {
      list: (requestOptions) => api.orders.list(requestOptions),
      refund: (id, input) => api.orders.refund(id, input),
    },
    budgets: {
      list: (requestOptions) => api.budgets.list(requestOptions),
    },
    rbac: {
      roles: {
        list: () => httpClient.request<{ items: RbacRole[] }>('/api/v1/roles').then((result) => result.items),
        create: (input) => httpClient.request<RbacRole>('/api/v1/roles', { method: 'POST', body: JSON.stringify(input) }),
      },
      roleBindings: {
        list: () => httpClient.request<{ items: RbacRoleBinding[] }>('/api/v1/role-bindings').then((result) => result.items),
        create: (input) => httpClient.request<RbacRoleBinding>('/api/v1/role-bindings', { method: 'POST', body: JSON.stringify(input) }),
      },
      auditLogs: {
        list: (input) => httpClient.request<PaginatedResult<RbacAuditLog>>('/api/v1/audit-logs', {
          query: {
            page: input?.page ?? 1,
            pageSize: input?.pageSize ?? 20,
            action: input?.action,
            resourceType: input?.resourceType,
            actorUserId: input?.actorUserId,
          },
        }),
      },
    },
  };
}

export const platformDataClient = createPlatformDataClient({
  apiMode: defaultApiMode,
  baseUrl: import.meta.env.VITE_API_BASE_URL || DEFAULT_BASE_URL,
  apiClient: defaultApiClient,
});
