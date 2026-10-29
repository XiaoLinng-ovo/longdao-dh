import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type {
  Budget,
  Category,
  Channel,
  Creator,
  Order,
  Workflow,
} from '@longdao/contracts';
import { QueryClientProvider } from '../../app/providers/query-provider';
import type { PlatformDataClient } from './platform-data-client';
import { createPlatformDataClient } from './platform-data-client';
import { PlatformDataProvider } from './platform-data-provider';
import { dataQueryKeys, useBudgetsQuery, useCategoriesQuery, useChannelsQuery, useCreatorsQuery, useOrdersQuery, useWorkflowsQuery } from './query-hooks';
import { createMockApi } from '../mock-api';
import { createServerApi, type ServerApiOptions } from '../server-api';

const okResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const category: Category = {
  id: 'cat-1',
  workspaceId: 'ws-1',
  parentId: null,
  name: '美妆',
  slug: 'beauty',
  level: 1,
  sortOrder: 1,
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const channel: Channel = {
  id: 'chn-douyin',
  workspaceId: 'ws-1',
  code: 'douyin',
  name: '抖音',
  status: 'active',
  metadata: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const creator: Creator = {
  id: 'creator-1',
  workspaceId: 'ws-1',
  externalId: null,
  displayName: '小敏的美妆日记',
  platform: '抖音',
  tier: '头部达人',
  followerCount: 1280000,
  metadata: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const order: Order = {
  id: 'order-1',
  workspaceId: 'ws-1',
  platform: '抖音',
  externalOrderId: 'dy-order-9001',
  productId: null,
  campaignId: null,
  amount: 199,
  currency: 'CNY',
  status: 'paid',
  refundAmount: 0,
  orderedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const workflow: Workflow = {
  id: 'workflow-1',
  workspaceId: 'ws-1',
  type: 'batch-fission',
  status: 'draft',
  currentStepId: null,
  productId: null,
  videoId: null,
  campaignId: null,
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const budget: Budget = {
  id: 'campaign-1',
  workspaceId: 'ws-1',
  campaignId: 'campaign-1',
  channel: 'douyin-ad',
  amount: 50000,
  spent: 23000,
  startAt: '2026-01-01T00:00:00.000Z',
  endAt: null,
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function createTestClient() {
  const api = createMockApi();
  const client = createPlatformDataClient({
    apiMode: 'mock',
    baseUrl: 'https://irrelevant.example.com',
    apiClient: api,
  });
  return { api, client };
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

async function waitForResourceQuery(result: { current: { isSuccess: boolean; data: unknown } }) {
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
}

describe('platform data resource mapping', () => {
  it('maps the extended MockApi resources through createPlatformDataClient', async () => {
    const { api, client } = createTestClient();

    const categoriesList = vi.spyOn(api.categories, 'list').mockResolvedValue([category]);
    const channelsList = vi.spyOn(api.channels, 'list').mockResolvedValue([channel]);
    const creatorsList = vi.spyOn(api.creators, 'list').mockResolvedValue([creator]);
    const ordersList = vi.spyOn(api.orders, 'list').mockResolvedValue([order]);
    const workflowsList = vi.spyOn(api.workflows, 'list').mockResolvedValue([workflow]);
    const budgetsList = vi.spyOn(api.budgets, 'list').mockResolvedValue([budget]);

    await expect(client.categories.list()).resolves.toEqual([category]);
    await expect(client.channels.list()).resolves.toEqual([channel]);
    await expect(client.creators.list()).resolves.toEqual([creator]);
    await expect(client.orders.list()).resolves.toEqual([order]);
    await expect(client.workflows.list()).resolves.toEqual([workflow]);
    await expect(client.budgets.list()).resolves.toEqual([budget]);

    expect(categoriesList).toHaveBeenCalledWith(undefined);
    expect(channelsList).toHaveBeenCalledWith(undefined);
    expect(creatorsList).toHaveBeenCalledWith(undefined);
    expect(ordersList).toHaveBeenCalledWith(undefined);
    expect(workflowsList).toHaveBeenCalledWith(undefined);
    expect(budgetsList).toHaveBeenCalledWith(undefined);
  });
});

describe('server resource list methods', () => {
  it('requests the extended resource list routes and returns directly mapped records', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input)).pathname;
      if (url.endsWith('/api/v1/categories')) return okResponse({ data: { items: [category] } });
      if (url.endsWith('/api/v1/channels')) return okResponse({ data: { items: [channel] } });
      if (url.endsWith('/api/v1/creators')) return okResponse({ data: { items: [creator] } });
      if (url.endsWith('/api/v1/orders')) return okResponse({ data: { items: [order] } });
      if (url.endsWith('/api/v1/workflows')) return okResponse({ data: { items: [workflow] } });
      if (url.endsWith('/api/v1/campaigns')) {
        return okResponse({
          data: {
            items: [{
              id: 'campaign-1',
              workspaceId: 'ws-1',
              name: 'campaign name',
              status: 'active',
              dailyBudget: 50000,
              totalBudget: null,
              targetRoi: null,
              startAt: '2026-01-01T00:00:00.000Z',
              endAt: null,
              spend: 23000,
              gmv: 80000,
              productId: 'p1',
              videoId: null,
              adAccountId: 'douyin-ad',
              createdBy: 'user-1',
              rejectReason: null,
              metadata: {},
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            }],
          },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as unknown as typeof fetch;

    const server = createServerApi({ baseUrl: 'https://api.example.com', fetchImpl });

    await expect(server.categories.list()).resolves.toEqual([category]);
    await expect(server.channels.list()).resolves.toEqual([channel]);
    await expect(server.creators.list()).resolves.toEqual([creator]);
    await expect(server.orders.list()).resolves.toEqual([order]);
    await expect(server.workflows.list()).resolves.toEqual([workflow]);
    await expect(server.budgets.list()).resolves.toEqual([budget]);

    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/categories?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/channels?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/creators?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/orders?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/workflows?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/api/v1/campaigns?page=1&pageSize=100', expect.objectContaining({ credentials: 'include' }));
  });
});

describe('extended resource query hooks', () => {
  it('uses stable query keys and returns results for the new resource hooks', async () => {
    const { api, client } = createTestClient();
    const queryClient = freshQueryClient();

    vi.spyOn(api.categories, 'list').mockResolvedValue([category]);
    vi.spyOn(api.channels, 'list').mockResolvedValue([channel]);
    vi.spyOn(api.creators, 'list').mockResolvedValue([creator]);
    vi.spyOn(api.orders, 'list').mockResolvedValue([order]);
    vi.spyOn(api.workflows, 'list').mockResolvedValue([workflow]);
    vi.spyOn(api.budgets, 'list').mockResolvedValue([budget]);

    const categories = renderHook(() => useCategoriesQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.categories());
    await waitForResourceQuery(categories.result);

    const channels = renderHook(() => useChannelsQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.channels());
    await waitForResourceQuery(channels.result);

    const creators = renderHook(() => useCreatorsQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.creators());
    await waitForResourceQuery(creators.result);

    const orders = renderHook(() => useOrdersQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.orders());
    await waitForResourceQuery(orders.result);

    const workflows = renderHook(() => useWorkflowsQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.workflows());
    await waitForResourceQuery(workflows.result);

    const budgets = renderHook(() => useBudgetsQuery(), { wrapper: createWrapper(client, queryClient) });
    expectCachedQueryKey(queryClient, dataQueryKeys.budgets());
    await waitForResourceQuery(budgets.result);

    expect(categories.result.current.data).toEqual([category]);
    expect(channels.result.current.data).toEqual([channel]);
    expect(creators.result.current.data).toEqual([creator]);
    expect(orders.result.current.data).toEqual([order]);
    expect(workflows.result.current.data).toEqual([workflow]);
    expect(budgets.result.current.data).toEqual([budget]);
  });
});
