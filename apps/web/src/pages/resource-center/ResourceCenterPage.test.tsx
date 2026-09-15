import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { ResourceCenterPage } from './ResourceCenterPage';
import type { Budget, Category, Channel, Creator, Order } from '@longdao/contracts';

const category: Category = { id: 'cat-1', workspaceId: 'ws-1', parentId: null, name: '美妆', slug: 'beauty', level: 1, sortOrder: 1, status: 'active', createdAt: 'now', updatedAt: 'now' };
const channel: Channel = { id: 'chn-1', workspaceId: 'ws-1', code: 'douyin', name: '抖音', status: 'active', metadata: {}, createdAt: 'now', updatedAt: 'now' };
const creator: Creator = { id: 'creator-1', workspaceId: 'ws-1', externalId: 'dy_1', displayName: '小敏', platform: '抖音', tier: '头部达人', followerCount: 1000, metadata: {}, createdAt: 'now', updatedAt: 'now' };
const order: Order = { id: 'order-1', workspaceId: 'ws-1', platform: '抖音', externalOrderId: 'dy-order-1', productId: 'p1', campaignId: null, amount: 199, currency: 'CNY', status: 'paid', refundAmount: 0, orderedAt: 'now', createdAt: 'now', updatedAt: 'now' };
const budget: Budget = { id: 'budget-1', workspaceId: 'ws-1', campaignId: 'campaign-1', channel: 'douyin', amount: 50000, spent: 23000, startAt: null, endAt: null, status: 'active', createdAt: 'now', updatedAt: 'now' };

function createClient(): PlatformDataClient {
  return {
    categories: { list: vi.fn().mockResolvedValue([category]) },
    channels: { list: vi.fn().mockResolvedValue([channel]) },
    creators: { list: vi.fn().mockResolvedValue([creator]) },
    orders: { list: vi.fn().mockResolvedValue([order]), refund: vi.fn() },
    budgets: { list: vi.fn().mockResolvedValue([budget]) },
  } as unknown as PlatformDataClient;
}

function renderPage(client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={client}><ResourceCenterPage /></PlatformDataProvider></QueryClientProvider>);
}

describe('ResourceCenterPage', () => {
  it('renders category resources by default and switches tabs', async () => {
    renderPage();
    await screen.findByText('美妆');
    expect(screen.getByText('类目资源')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '渠道' }));
    await screen.findByText('渠道资源');
    expect(screen.getByText('抖音')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '达人' }));
    await screen.findByText('达人资源');
    expect(screen.getByText('小敏')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '订单' }));
    await screen.findByText('订单资源');
    expect(screen.getByText('dy-order-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '预算' }));
    await screen.findByText('预算资源');
    expect(screen.getByText('¥50,000.00')).toBeInTheDocument();
  });

  it('renders empty category resources', async () => {
    const client = createClient();
    (client.categories.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderPage(client);
    await waitFor(() => expect(screen.getByText('暂无类目数据')).toBeInTheDocument());
  });
});
