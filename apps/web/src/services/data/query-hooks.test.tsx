import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '../../app/providers/query-provider';
import type { DashboardSnapshot, Product, ProductFilters, VideoFilters } from '../../features/workspace/types';
import { PlatformDataProvider } from './platform-data-provider';
import { defaultProductFilters, defaultVideoFilters } from './platform-data-client';
import type { PlatformDataClient } from './platform-data-client';
import {
  dataQueryKeys,
  useCampaignsQuery,
  useDashboardQuery,
  useProductsQuery,
  useVideoMaterialsQuery,
} from './query-hooks';

const dashboardSnapshot: DashboardSnapshot = {
  gmv: 4820000,
  orders: 28640,
  spend: 1260000,
  roi: 3.85,
  refundRate: 1.8,
  productCount: 128,
  activeCampaignCount: 3,
  pendingMaterialCount: 5,
};

const sampleProduct: Product = {
  id: 'p1',
  name: '黄皮腮红',
  category: '美妆',
  subcategory: '腮红',
  leafCategory: '黄皮腮红',
  gmv: 482000,
  growth: 0.21,
  conversionRate: 0.09,
  sales: 1900,
};

function createMockClient(overrides: Partial<PlatformDataClient> = {}): PlatformDataClient {
  return {
    dashboard: { get: vi.fn() },
    products: { list: vi.fn() },
    videoMaterials: { list: vi.fn() },
    campaigns: { list: vi.fn(), metrics: vi.fn() },
    generationTasks: { list: vi.fn().mockResolvedValue([]) },
    analytics: { get: vi.fn() },
    finance: { get: vi.fn() },
    workflows: { list: vi.fn().mockResolvedValue([]) },
    categories: { list: vi.fn().mockResolvedValue([]) },
    channels: { list: vi.fn().mockResolvedValue([]) },
    creators: { list: vi.fn().mockResolvedValue([]) },
    orders: { list: vi.fn().mockResolvedValue([]) },
    budgets: { list: vi.fn().mockResolvedValue([]) },
    ...overrides,
  } as PlatformDataClient;
}

function createWrapper(client: PlatformDataClient, queryClient: QueryClient) {
  return ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>{children}</PlatformDataProvider>
    </QueryClientProvider>
  );
}

function freshQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  });
}

function expectCachedQueryKey(queryClient: QueryClient, queryKey: readonly unknown[]) {
  expect(queryClient.getQueryCache().getAll().map((query) => query.queryKey)).toContainEqual(queryKey);
}

describe('query-hooks', () => {
  it('loads dashboard query with a stable key and success state', async () => {
    let resolveDashboard!: (value: DashboardSnapshot) => void;
    const dashboardGet = vi.fn(() => new Promise<DashboardSnapshot>((resolve) => {
      resolveDashboard = resolve;
    }));
    const client = createMockClient({ dashboard: { get: dashboardGet } });
    const queryClient = freshQueryClient();

    const { result } = renderHook(() => useDashboardQuery(), {
      wrapper: createWrapper(client, queryClient),
    });

    expectCachedQueryKey(queryClient, dataQueryKeys.dashboard());
    expect(result.current.isLoading).toBe(true);
    expect(dashboardGet).toHaveBeenCalled();

    await act(async () => {
      resolveDashboard(dashboardSnapshot);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(dashboardSnapshot);
  });

  it('merges product filters into the query key and loads product rows', async () => {
    const productsList = vi.fn().mockResolvedValue([sampleProduct]);
    const client = createMockClient({ products: { list: productsList } });
    const queryClient = freshQueryClient();
    const filters: Partial<ProductFilters> = { keyword: '腮红', leaderboard: 'gmv' };
    const merged: ProductFilters = { ...defaultProductFilters, ...filters };

    const { result } = renderHook(() => useProductsQuery({ filters }), {
      wrapper: createWrapper(client, queryClient),
    });

    expectCachedQueryKey(queryClient, dataQueryKeys.products(merged));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(productsList).toHaveBeenCalledWith(merged);
    expect(result.current.data).toEqual([sampleProduct]);
  });

  it('loads campaign summaries with a stable query key', async () => {
    const campaignsList = vi.fn().mockResolvedValue([
      { id: 'c1', productId: 'p1', videoId: 'v1', status: 'running', budget: 50000 },
    ]);
    const client = createMockClient({ campaigns: { list: campaignsList, metrics: vi.fn(), save: vi.fn(), intelligence: vi.fn(), submit: vi.fn(), withdraw: vi.fn(), pause: vi.fn(), resume: vi.fn(), launch: vi.fn(), orders: vi.fn(), attributions: vi.fn() } });
    const queryClient = freshQueryClient();

    const { result } = renderHook(() => useCampaignsQuery(), {
      wrapper: createWrapper(client, queryClient),
    });

    expectCachedQueryKey(queryClient, dataQueryKeys.campaigns());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(campaignsList).toHaveBeenCalledWith(undefined);
    expect(result.current.data).toHaveLength(1);
  });

  it('merges video material filters into the query key and loads material rows', async () => {
    const videoMaterialsList = vi.fn().mockResolvedValue([
      {
        id: 'v1',
        productId: 'p1',
        title: '黄皮腮红怎么选？这块真的显白',
        creatorName: '小敏的美妆日记',
        platform: '抖音',
        views: 3800000,
        conversionRate: 8.9,
        durationSeconds: 42,
      },
    ]);
    const client = createMockClient({ videoMaterials: { list: videoMaterialsList } });
    const queryClient = freshQueryClient();
    const filters: Partial<VideoFilters> = { platform: '抖音', sort: 'views' };
    const merged: VideoFilters = { ...defaultVideoFilters, ...filters };

    const { result } = renderHook(() => useVideoMaterialsQuery({ filters }), {
      wrapper: createWrapper(client, queryClient),
    });

    expectCachedQueryKey(queryClient, dataQueryKeys.videoMaterials(merged));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(videoMaterialsList).toHaveBeenCalledWith(merged);
    expect(result.current.data).toHaveLength(1);
  });
});
