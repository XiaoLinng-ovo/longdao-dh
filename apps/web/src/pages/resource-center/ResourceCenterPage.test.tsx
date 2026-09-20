import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { ResourceCenterPage } from './ResourceCenterPage';
import type { Budget, Category, Channel, Creator, Order } from '@longdao/contracts';
import type { PlatformAsset } from '../../features/workspace/types';

const category: Category = { id: 'cat-1', workspaceId: 'ws-1', parentId: null, name: '美妆', slug: 'beauty', level: 1, sortOrder: 1, status: 'active', createdAt: 'now', updatedAt: 'now' };
const channel: Channel = { id: 'chn-1', workspaceId: 'ws-1', code: 'douyin', name: '抖音', status: 'active', metadata: {}, createdAt: 'now', updatedAt: 'now' };
const creator: Creator = { id: 'creator-1', workspaceId: 'ws-1', externalId: 'dy_1', displayName: '小敏', platform: '抖音', tier: '头部达人', followerCount: 1000, metadata: {}, createdAt: 'now', updatedAt: 'now' };
const order: Order = { id: 'order-1', workspaceId: 'ws-1', platform: '抖音', externalOrderId: 'dy-order-1', productId: 'p1', campaignId: null, amount: 199, currency: 'CNY', status: 'paid', refundAmount: 0, orderedAt: 'now', createdAt: 'now', updatedAt: 'now' };
const asset: PlatformAsset = { id: 'asset-1', assetType: 'video', mimeType: 'video/mp4', byteSize: 123456, durationSeconds: 42, status: 'ready', sourceAssetId: 'v1' };
const budget: Budget = { id: 'budget-1', workspaceId: 'ws-1', campaignId: 'campaign-1', channel: 'douyin', amount: 50000, spent: 23000, startAt: null, endAt: null, status: 'active', createdAt: 'now', updatedAt: 'now' };

function createClient(): PlatformDataClient & { orders: { list: ReturnType<typeof vi.fn>; refund: ReturnType<typeof vi.fn> } } {
  return {
    assets: { list: vi.fn().mockResolvedValue([asset]), uploadUrl: vi.fn().mockResolvedValue({ uploadUrl: 'https://up.test/put', expiresInSeconds: 3600, objectKey: 'assets/input/x.mp4', method: 'PUT' }), updateStatus: vi.fn().mockResolvedValue({ ...asset, status: 'ready' }) },
    categories: { list: vi.fn().mockResolvedValue([category]) },
    channels: { list: vi.fn().mockResolvedValue([channel]) },
    creators: { list: vi.fn().mockResolvedValue([creator]) },
    orders: { list: vi.fn().mockResolvedValue([order]), refund: vi.fn().mockResolvedValue({ ...order, status: 'refunded', refundAmount: order.amount }) },
    budgets: { list: vi.fn().mockResolvedValue([budget]) },
  } as unknown as PlatformDataClient & { orders: { list: ReturnType<typeof vi.fn>; refund: ReturnType<typeof vi.fn> } };
}

function renderPage(client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={client}><ResourceCenterPage /></PlatformDataProvider></QueryClientProvider>) };
}

describe('ResourceCenterPage', () => {
  it('renders category resources by default and switches tabs', async () => {
    renderPage();
    await screen.findByText('美妆');
    expect(screen.getByText('类目资源')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '素材资产' }));
    expect(await screen.findByText('asset-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '渠道' }));
    await screen.findByText('渠道资源');
    expect(screen.getByText('抖音')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '达人' }));
    await screen.findByText('达人资源');
    expect(screen.getByText('小敏')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '订单' }));
    await screen.findByText('dy-order-1');
    expect(screen.getByText('订单资源')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '预算' }));
    await screen.findByText('预算资源');
    expect(screen.getByText('¥50,000.00')).toBeInTheDocument();
  });

  it('refunds a paid order and refreshes the order list', async () => {
    const { client } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '订单' }));
    const refundButton = await screen.findByRole('button', { name: '全额退款' });
    fireEvent.click(refundButton);
    await waitFor(() => expect(client.orders.refund).toHaveBeenCalledWith('order-1', { status: 'refunded' }));
  });

  it('renders empty category resources', async () => {
    const client = createClient();
    (client.categories.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderPage(client);
    await waitFor(() => expect(screen.getByText('暂无类目数据')).toBeInTheDocument());
  });

  it('requests an upload authorization URL', async () => {
    const { client } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '素材资产' }));
    const input = await screen.findByLabelText('素材对象键');
    fireEvent.change(input, { target: { value: 'assets/input/x.mp4' } });
    fireEvent.click(screen.getByRole('button', { name: '申请上传授权' }));
    await waitFor(() => expect(client.assets.uploadUrl).toHaveBeenCalledWith({ assetType: 'video', mimeType: 'video/mp4', objectKey: 'assets/input/x.mp4' }));
    await screen.findByText('上传地址已生成');
  });

  it('updates an asset status to failed', async () => {
    const { client } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '素材资产' }));
    const btn = await screen.findByRole('button', { name: '标记失败' });
    fireEvent.click(btn);
    await waitFor(() => expect(client.assets.updateStatus).toHaveBeenCalledWith('asset-1', { status: 'failed' }));
  });
});
