import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  CampaignSummary,
  CampaignMetricListInput,
  CampaignMetricSummary,
  DashboardSnapshot,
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
  Product,
  ProductFilters,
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
  AiCostReport,
  ReviewSummary,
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
  BrandCreateInput,
  AdAccount,
  AdAccountCreateInput,
  AdAccountUpdateInput,
  AdAccountListInput,
  AdflowIntelligence,
  AdflowIntelligenceInput,
  AiModelConfig,
  AiModelConfigCreateInput,
  AiModelConfigUpdateInput,
  AiModelConnectionTestResult,
  AiModelTestModelsInput,
  AiModelTestModelsResult,
  PlatformAdminUser,
  PlatformAdminUserPage,
  PlatformAdminUserPageInput,
  PlatformAdminUserUpdateInput,
  PlatformAiConfig,
  PlatformAiCapability,
  PlatformAiCapabilityConfig,
  PlatformAiCapabilityInput,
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
import { apiBaseUrl as defaultApiBaseUrl, apiClient as defaultApiClient, apiMode as defaultApiMode, type ApiMode } from '../api-client';
import { useGlobalStore } from '../../app/providers/global-store';
import type { MockApi, MockRequestOptions } from '../mock-api';
import { createMockApi } from '../mock-api';
import { createServerApi } from '../server-api';
import type { HttpClient } from './http-client';

const DEFAULT_BASE_URL = defaultApiBaseUrl;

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
  workspaces: {
    list(options?: MockRequestOptions): Promise<WorkspaceSummary[]>;
    select(id: string, options?: MockRequestOptions): Promise<WorkspaceSummary>;
    listMembers(id: string, options?: MockRequestOptions): Promise<WorkspaceMember[]>;
    addMember(id: string, input: WorkspaceMemberCreateInput & MockRequestOptions): Promise<WorkspaceMember>;
    updateMember(id: string, membershipId: string, input: WorkspaceMemberUpdateInput & MockRequestOptions): Promise<WorkspaceMember>;
    removeMember(id: string, membershipId: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
  };
  brands: {
    list(options?: MockRequestOptions): Promise<BrandSummary[]>;
    create(input: BrandCreateInput & MockRequestOptions): Promise<BrandSummary>;
  };
  brandAccessGrants: {
    list(input?: BrandAccessGrantListInput & MockRequestOptions): Promise<PaginatedResult<BrandAccessGrantRecord>>;
    create(input: BrandAccessGrantCreateInput & MockRequestOptions): Promise<BrandAccessGrantRecord>;
    revoke(id: string, options?: MockRequestOptions): Promise<BrandAccessGrantRecord>;
  };
  adAccounts: {
    list(input?: AdAccountListInput & MockRequestOptions): Promise<PaginatedResult<AdAccount>>;
    create(input: AdAccountCreateInput & MockRequestOptions): Promise<AdAccount>;
    get(id: string, options?: MockRequestOptions): Promise<AdAccount>;
    update(id: string, input: AdAccountUpdateInput & MockRequestOptions): Promise<AdAccount>;
  };
  aiModels: {
    list(options?: MockRequestOptions): Promise<AiModelConfig[]>;
    create(input: AiModelConfigCreateInput & MockRequestOptions): Promise<AiModelConfig>;
    update(id: string, input: AiModelConfigUpdateInput & MockRequestOptions): Promise<AiModelConfig>;
    remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
    testConnection(id: string, options?: MockRequestOptions): Promise<AiModelConnectionTestResult>;
    testModels(input: AiModelTestModelsInput & MockRequestOptions): Promise<AiModelTestModelsResult>;
  };
  campaigns: {
    list(options?: MockRequestOptions): Promise<CampaignSummary[]>;
    save(input: CampaignDraft & MockRequestOptions): Promise<Campaign>;
    intelligence(input: AdflowIntelligenceInput & MockRequestOptions): Promise<AdflowIntelligence>;
    metrics(id: string, input?: CampaignMetricListInput & MockRequestOptions): Promise<PaginatedResult<CampaignMetricSummary>>;
      submit(id: string, options?: MockRequestOptions): Promise<Campaign>;
      withdraw(id: string, options?: MockRequestOptions): Promise<Campaign>;
      pause(id: string, options?: MockRequestOptions): Promise<Campaign>;
      resume(id: string, options?: MockRequestOptions): Promise<Campaign>;
      launch(id: string, options?: MockRequestOptions): Promise<Campaign>;
    orders(id: string, options?: MockRequestOptions): Promise<Order[]>;
    attributions(id: string, options?: MockRequestOptions): Promise<AttributionRecord[]>;
  };
  generationTasks: {
    list(input?: GenerationTaskListInput): Promise<GenerationTask[]>;
    get(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    versions(id: string, options?: MockRequestOptions): Promise<GenerationVersion[]>;
    createVersion(id: string, input: GenerationVersionCreateInput): Promise<GenerationVersion>;
    cancel(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    retry(id: string, options?: MockRequestOptions): Promise<GenerationTask>;
    create(input: GenerationTaskCreateInput & MockRequestOptions): Promise<GenerationTask>;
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
    export(period: string, options?: MockRequestOptions & { productId?: string }): Promise<string>;
    aiCost(options?: MockRequestOptions): Promise<AiCostReport>;
    views: {
      list(input?: AnalyticsViewListInput & MockRequestOptions): Promise<AnalyticsView[]>;
      get(id: string, options?: MockRequestOptions): Promise<AnalyticsView>;
      save(input: AnalyticsViewCreateInput & MockRequestOptions): Promise<AnalyticsView>;
      update(id: string, input: AnalyticsViewUpdateInput & MockRequestOptions): Promise<AnalyticsView>;
      remove(id: string, options?: MockRequestOptions): Promise<{ deleted: boolean; id: string }>;
      result(id: string, options?: MockRequestOptions): Promise<MetricAggregationResult>;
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
    syncOrders(id: string, options?: MockRequestOptions): Promise<PlatformConnectionOrderSyncResult>;
    syncStatus(id: string, options?: MockRequestOptions): Promise<PlatformConnectionSyncStatus>;
  };
  finance: {
    get(options?: MockRequestOptions): Promise<FinanceReport>;
  };
  assets: {
    list(options?: MockRequestOptions): Promise<PlatformAsset[]>;
    uploadUrl(input: PlatformAssetUploadInput): Promise<PlatformAssetUploadUrl>;
    uploadVideo(file: File, productId: string | null, title: string, metadata?: Record<string, unknown>): Promise<VideoMaterial>;
    updateStatus(id: string, input: PlatformAssetStatusInput): Promise<PlatformAsset>;
  };
  workflows: {
    list(options?: MockRequestOptions): Promise<Workflow[]>;
    get(id: string, options?: MockRequestOptions): Promise<Workflow>;
    start(id: string, options?: MockRequestOptions): Promise<Workflow>;
    create(input: {
      type: string;
      productId?: string;
      videoId?: string;
      campaignId?: string;
      steps: Array<{ stepType: string; inputRefs?: Record<string, unknown>; outputRefs?: Record<string, unknown> }>;
    } & MockRequestOptions): Promise<Workflow>;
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
  admin?: {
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
      getWorkspaceId: () => useGlobalStore.getState().currentWorkspace?.id ?? null,
    });
  }
  return createMockApi();
}

export function createPlatformDataClient(options: PlatformDataClientOptions = {}): PlatformDataClient {
  const mode = options.apiMode ?? defaultApiMode;
  const baseUrl = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const api = resolveLegacyApi(options, mode, baseUrl, fetchImpl);
  const adminApi = 'admin' in api ? api.admin as NonNullable<PlatformDataResourceMap['admin']> : undefined;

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
    workspaces: {
      list: (requestOptions) => api.workspaces.list(requestOptions),
      select: (id, requestOptions) => api.workspaces.select(id, requestOptions),
      listMembers: (id, requestOptions) => api.workspaces.listMembers(id, requestOptions),
      addMember: (id, input) => api.workspaces.addMember(id, input),
      updateMember: (id, membershipId, input) => api.workspaces.updateMember(id, membershipId, input),
      removeMember: (id, membershipId, requestOptions) => api.workspaces.removeMember(id, membershipId, requestOptions),
    },
    brands: {
      list: (requestOptions) => api.brands.list(requestOptions),
      create: (input) => api.brands.create(input),
    },
    brandAccessGrants: {
      list: (input) => api.brandAccessGrants.list(input),
      create: (input) => api.brandAccessGrants.create(input),
      revoke: (id, requestOptions) => api.brandAccessGrants.revoke(id, requestOptions),
    },
    adAccounts: {
      list: (input) => api.adAccounts.list(input),
      create: (input) => api.adAccounts.create(input),
      get: (id, options) => api.adAccounts.get(id, options),
      update: (id, input) => api.adAccounts.update(id, input),
    },
    aiModels: {
      list: (options) => api.aiModels.list(options),
      create: (input) => api.aiModels.create(input),
      update: (id, input) => api.aiModels.update(id, input),
      remove: (id, options) => api.aiModels.remove(id, options),
      testConnection: (id, options) => api.aiModels.testConnection(id, options),
      testModels: (input) => api.aiModels.testModels(input),
    },
    campaigns: {
      list: (requestOptions) => api.campaigns.list(requestOptions),
      save: (input) => api.campaigns.save(input),
      intelligence: (input) => api.campaigns.intelligence(input),
      metrics: (id, input) => api.campaigns.metrics(id, input),
        submit: (id, requestOptions) => api.campaigns.submit(id, requestOptions),
        withdraw: (id, requestOptions) => api.campaigns.withdraw(id, requestOptions),
        pause: (id, requestOptions) => api.campaigns.pause(id, requestOptions),
        resume: (id, requestOptions) => api.campaigns.resume(id, requestOptions),
        launch: (id, requestOptions) => api.campaigns.launch(id, requestOptions),
      orders: (id, options) => api.campaigns.orders(id, options),
      attributions: (id, options) => api.campaigns.attributions(id, options),
    },
    generationTasks: {
      create: (input) => api.generationTasks.create(input),
      list: (input) => api.generationTasks.list(input),
      get: (id, options) => api.generationTasks.get(id, options),
      versions: (id, options) => api.generationTasks.versions(id, options),
      createVersion: (id, input) => api.generationTasks.createVersion(id, input),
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
        result: (id, options) => api.analytics.views.result(id, options),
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
      syncOrders: (id, options) => api.platformConnections.syncOrders(id, options),
      syncStatus: (id, options) => api.platformConnections.syncStatus(id, options),
    },
    assets: {
      list: (requestOptions) => api.assets.list(requestOptions),
      uploadUrl: (input) => api.assets.uploadUrl(input),
      uploadVideo: (file, productId, title, metadata) => api.assets.uploadVideo(file, productId, title, metadata),
      updateStatus: (id, input) => api.assets.updateStatus(id, input),
    },
    workflows: {
      list: (requestOptions) => api.workflows.list(requestOptions),
      get: (id, requestOptions) => api.workflows.get(id, requestOptions),
      start: (id, requestOptions) => api.workflows.start(id, requestOptions),
      create: (input) => api.workflows.create(input),
      completeStep: (id, input) => api.workflows.completeStep(id, input),
      failStep: (id, input) => api.workflows.failStep(id, input),
      skipStep: (id, requestOptions) => api.workflows.skipStep(id, requestOptions),
    },
    reviews: {
      summary: (requestOptions) => api.reviews.summary(requestOptions),
      listVideos: (requestOptions) => api.reviews.listVideos(requestOptions),
      approveVideo: (id, requestOptions) => api.reviews.approveVideo(id, requestOptions),
      rejectVideo: (id, reason, requestOptions) => api.reviews.rejectVideo(id, reason, requestOptions),
      listCampaigns: (requestOptions) => api.reviews.listCampaigns(requestOptions),
      approveCampaign: (id, requestOptions) => api.reviews.approveCampaign(id, requestOptions),
      rejectCampaign: (id, reason, requestOptions) => api.reviews.rejectCampaign(id, reason, requestOptions),
      listGenerations: (requestOptions) => api.reviews.listGenerations(requestOptions),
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
        list: () => api.rbac.roles.list(),
        create: (input) => api.rbac.roles.create(input),
      },
      roleBindings: {
        list: () => api.rbac.roleBindings.list(),
        create: (input) => api.rbac.roleBindings.create(input),
      },
      auditLogs: {
        list: (input) => api.rbac.auditLogs.list(input),
      },
    },
    admin: adminApi ? {
      users: {
        list: () => adminApi.users.list(),
        ...(adminApi.users.page?{page:(input:PlatformAdminUserPageInput)=>adminApi.users.page!(input)}:{}),
        update: (userId, input) => adminApi.users.update(userId, input),
      },
      aiConfig: {
        get: () => adminApi.aiConfig.get(),
        save: (input) => adminApi.aiConfig.save(input),
      },
      aiCapabilities: {
        list: () => adminApi.aiCapabilities.list(),
        save: (capability, input) => adminApi.aiCapabilities.save(capability, input),
      },
    } : undefined,
  };
}

export const platformDataClient = createPlatformDataClient({
  apiMode: defaultApiMode,
  baseUrl: import.meta.env.VITE_API_BASE_URL || DEFAULT_BASE_URL,
  apiClient: defaultApiClient,
});
