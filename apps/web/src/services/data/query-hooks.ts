import { useQuery } from '@tanstack/react-query';
import type {
  AnalyticsViewListInput,
  GenerationTaskListInput,
  PlatformConnectionListInput,
  ProductFilters,
  VideoFilters,
  RbacAuditLogListInput,
} from '../../features/workspace/types';
import type { MockRequestOptions } from '../mock-api';
import { defaultProductFilters, defaultVideoFilters } from './platform-data-client';
import { usePlatformDataContext } from './platform-data-provider';

export const dataQueryKeys = {
  all: ['platform-data'] as const,
  dashboard: () => [...dataQueryKeys.all, 'dashboard'] as const,
  campaignPerformance: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'campaign-performance', options] as const,
  analyticsViews: (input: AnalyticsViewListInput = {}) => [...dataQueryKeys.all, 'analytics-views', input] as const,
  analyticsView: (id: string) => [...dataQueryKeys.all, 'analytics-view', id] as const,
  generationTasks: (input: GenerationTaskListInput = {}) => [...dataQueryKeys.all, 'generation-tasks', input] as const,
  generationTask: (id: string) => [...dataQueryKeys.all, 'generation-task', id] as const,
  campaignOrders: (id: string, options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'campaign-orders', id, options] as const,
  campaignAttributions: (id: string, options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'campaign-attributions', id, options] as const,
  products: (filters: ProductFilters = defaultProductFilters) => [...dataQueryKeys.all, 'products', filters] as const,
  campaigns: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'campaigns', options] as const,
  videoMaterials: (filters: VideoFilters = defaultVideoFilters) => [...dataQueryKeys.all, 'video-materials', filters] as const,
  platformConnections: (input: PlatformConnectionListInput = {}) => [...dataQueryKeys.all, 'platform-connections', input] as const,
  workflows: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'workflows', options] as const,
  reviewsSummary: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'reviews-summary', options] as const,
  aiCost: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'ai-cost', options] as const,
  categories: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'categories', options] as const,
  channels: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'channels', options] as const,
  creators: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'creators', options] as const,
  orders: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'orders', options] as const,
  budgets: (options: MockRequestOptions | 'all' = 'all') => [...dataQueryKeys.all, 'budgets', options] as const,
  roles: () => [...dataQueryKeys.all, 'roles'] as const,
  roleBindings: () => [...dataQueryKeys.all, 'role-bindings'] as const,
  auditLogs: (input: RbacAuditLogListInput = {}) => [...dataQueryKeys.all, 'audit-logs', input] as const,
};

export function useCampaignPerformanceQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.campaignPerformance(requestOptions),
    queryFn: () => client.analytics.campaignPerformance(requestOptions),
    enabled,
  });
}

export function useAnalyticsViewsQuery(options: { input?: AnalyticsViewListInput; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const input = options.input ?? {};
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.analyticsViews(input),
    queryFn: () => client.analytics.views.list(input),
    enabled,
  });
}

export function useGenerationTasksQuery(options: { input?: GenerationTaskListInput; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const input = options.input ?? {};
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.generationTasks(input),
    queryFn: () => client.generationTasks.list(input),
    enabled,
  });
}

export function useGenerationTaskQuery(id: string, options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false && Boolean(id);
  return useQuery({
    queryKey: dataQueryKeys.generationTask(id),
    queryFn: () => client.generationTasks.get(id, options.requestOptions),
    enabled,
  });
}

export function useAnalyticsViewQuery(id: string, options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false && Boolean(id);
  return useQuery({
    queryKey: dataQueryKeys.analyticsView(id),
    queryFn: () => client.analytics.views.get(id, options.requestOptions),
    enabled,
  });
}

export function useCampaignOrdersQuery(id: string, options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false && Boolean(id);
  return useQuery({
    queryKey: dataQueryKeys.campaignOrders(id, options.requestOptions),
    queryFn: () => client.campaigns.orders(id, options.requestOptions),
    enabled,
  });
}

export function useCampaignAttributionsQuery(id: string, options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false && Boolean(id);
  return useQuery({
    queryKey: dataQueryKeys.campaignAttributions(id, options.requestOptions),
    queryFn: () => client.campaigns.attributions(id, options.requestOptions),
    enabled,
  });
}

export function useDashboardQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.dashboard(),
    queryFn: () => client.dashboard.get(options.requestOptions),
    enabled,
  });
}

export function useProductsQuery(options: { filters?: Partial<ProductFilters>; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const filters: ProductFilters = { ...defaultProductFilters, ...options.filters };
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.products(filters),
    queryFn: () => client.products.list(filters),
    enabled,
  });
}

export function useCampaignsQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.campaigns(requestOptions),
    queryFn: () => client.campaigns.list(requestOptions),
    enabled,
  });
}

export function useVideoMaterialsQuery(options: { filters?: Partial<VideoFilters>; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const filters: VideoFilters = { ...defaultVideoFilters, ...options.filters };
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.videoMaterials(filters),
    queryFn: () => client.videoMaterials.list(filters),
    enabled,
  });
}

export function useWorkflowsQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.workflows(requestOptions),
    queryFn: () => client.workflows.list(requestOptions),
    enabled,
  });
}

export function useReviewsSummaryQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.reviewsSummary(requestOptions),
    queryFn: () => client.reviews.summary(requestOptions),
    enabled,
  });
}

export function useAiCostQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.aiCost(requestOptions),
    queryFn: () => client.analytics.aiCost(requestOptions),
    enabled,
  });
}

export function useCategoriesQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.categories(requestOptions),
    queryFn: () => client.categories.list(requestOptions),
    enabled,
  });
}

export function useChannelsQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.channels(requestOptions),
    queryFn: () => client.channels.list(requestOptions),
    enabled,
  });
}

export function useCreatorsQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.creators(requestOptions),
    queryFn: () => client.creators.list(requestOptions),
    enabled,
  });
}

export function useOrdersQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.orders(requestOptions),
    queryFn: () => client.orders.list(requestOptions),
    enabled,
  });
}

export function useBudgetsQuery(options: { requestOptions?: MockRequestOptions; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const requestOptions = options.requestOptions;
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.budgets(requestOptions),
    queryFn: () => client.budgets.list(requestOptions),
    enabled,
  });
}


export function useRolesQuery(options: { enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.roles(),
    queryFn: () => client.rbac.roles.list(),
    enabled,
  });
}

export function useRoleBindingsQuery(options: { enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.roleBindings(),
    queryFn: () => client.rbac.roleBindings.list(),
    enabled,
  });
}

export function useAuditLogsQuery(options: { input?: RbacAuditLogListInput; enabled?: boolean } = {}) {
  const { client } = usePlatformDataContext();
  const input = options.input ?? {};
  const enabled = options.enabled !== false;
  return useQuery({
    queryKey: dataQueryKeys.auditLogs(input),
    queryFn: () => client.rbac.auditLogs.list(input),
    enabled,
  });
}

export type AnalyticsViewsQuery = ReturnType<typeof useAnalyticsViewsQuery>;
export type GenerationTasksQuery = ReturnType<typeof useGenerationTasksQuery>;
export type GenerationTaskQuery = ReturnType<typeof useGenerationTaskQuery>;
export type AnalyticsViewQuery = ReturnType<typeof useAnalyticsViewQuery>;
export type CampaignOrdersQuery = ReturnType<typeof useCampaignOrdersQuery>;
export type CampaignAttributionsQuery = ReturnType<typeof useCampaignAttributionsQuery>;
export type CampaignPerformanceQuery = ReturnType<typeof useCampaignPerformanceQuery>;
export type DashboardQuery = ReturnType<typeof useDashboardQuery>;
export type ProductsQuery = ReturnType<typeof useProductsQuery>;
export type CampaignsQuery = ReturnType<typeof useCampaignsQuery>;
export type VideoMaterialsQuery = ReturnType<typeof useVideoMaterialsQuery>;
export type WorkflowsQuery = ReturnType<typeof useWorkflowsQuery>;
export type ReviewsSummaryQuery = ReturnType<typeof useReviewsSummaryQuery>;
export type AiCostQuery = ReturnType<typeof useAiCostQuery>;
export type CategoriesQuery = ReturnType<typeof useCategoriesQuery>;
export type ChannelsQuery = ReturnType<typeof useChannelsQuery>;
export type CreatorsQuery = ReturnType<typeof useCreatorsQuery>;
export type OrdersQuery = ReturnType<typeof useOrdersQuery>;
export type BudgetsQuery = ReturnType<typeof useBudgetsQuery>;
export type RolesQuery = ReturnType<typeof useRolesQuery>;
export type RoleBindingsQuery = ReturnType<typeof useRoleBindingsQuery>;
export type AuditLogsQuery = ReturnType<typeof useAuditLogsQuery>;
