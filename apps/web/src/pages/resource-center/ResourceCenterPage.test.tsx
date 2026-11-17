import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    products: { list: vi.fn().mockResolvedValue([{ id: 'p1', name: '测试商品' }]) },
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
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders material assets by default and switches tabs', async () => {
    renderPage();
    const preview = await screen.findByTestId('asset-preview-asset-1');
    expect(preview).toHaveAttribute('src', expect.stringContaining('/api/v1/assets/asset-1/content'));
    expect(screen.queryByText('asset-1')).not.toBeInTheDocument();
    expect(screen.queryByText('v1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '类目' }));
    expect(await screen.findByText('美妆')).toBeInTheDocument();
    expect(screen.getByText('类目资源')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '达人' }));
    await screen.findByText('达人资源');
    expect(screen.getByText('小敏')).toBeInTheDocument();

  });

  it('hides advertising resource tabs and does not fetch their data', async () => {
    const { client } = renderPage();
    await screen.findByTestId('asset-preview-asset-1');
    for (const name of ['渠道', '订单', '预算']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(client.channels.list).not.toHaveBeenCalled();
    expect(client.orders.list).not.toHaveBeenCalled();
    expect(client.budgets.list).not.toHaveBeenCalled();
  });

  it('renders empty category resources', async () => {
    const client = createClient();
    (client.categories.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderPage(client);
    fireEvent.click(screen.getByRole('button', { name: '类目' }));
    await waitFor(() => expect(screen.getByText(/当前工作空间暂无类目数据。/ )).toBeInTheDocument());
  });

  it('requests an upload authorization URL', async () => {
    const { client } = renderPage();
    const input = await screen.findByLabelText('素材对象键');
    fireEvent.change(input, { target: { value: 'assets/input/x.mp4' } });
    fireEvent.click(screen.getByRole('button', { name: '申请上传授权' }));
    await waitFor(() => expect(client.assets.uploadUrl).toHaveBeenCalledWith({ assetType: 'video', mimeType: 'video/mp4', objectKey: 'assets/input/x.mp4' }));
    await screen.findByText('上传地址已生成');
  });

  it('updates an asset status to failed', async () => {
    const { client } = renderPage();
    const btn = await screen.findByRole('button', { name: '标记失败' });
    fireEvent.click(btn);
    await waitFor(() => expect(client.assets.updateStatus).toHaveBeenCalledWith('asset-1', { status: 'failed' }));
  });

  it('downloads unsaved material assets', async () => {
    const blob = new Blob(['asset content'], { type: 'video/mp4' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: vi.fn().mockResolvedValue(blob) });
    const createObjectURL = vi.fn().mockReturnValue('blob:asset-download');
    const revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: '下载素材' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/v1/assets/asset-1/content'), { credentials: 'include' }));
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(click).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:asset-download');
  });

  it('does not offer a download for saved material assets', async () => {
    const client = createClient();
    (client.assets.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...asset, resourceCenterSaved: true }]);
    renderPage(client);

    await screen.findByTestId('asset-preview-asset-1');
    expect(screen.queryByRole('button', { name: '下载素材' })).not.toBeInTheDocument();
  });

  it('uses the linked thumbnail image for video assets', async () => {
    const client = createClient();
    const thumbnail: PlatformAsset = { id: 'thumbnail-1', assetType: 'thumbnail', mimeType: 'image/jpeg', byteSize: 1234, durationSeconds: 0, status: 'ready', sourceAssetId: 'asset-1' };
    (client.assets.list as ReturnType<typeof vi.fn>).mockResolvedValue([asset, thumbnail]);
    renderPage(client);

    const videoPreview = await screen.findByTestId('asset-preview-asset-1');
    expect(videoPreview.tagName).toBe('IMG');
    expect(videoPreview).toHaveAttribute('src', expect.stringContaining('/api/v1/assets/thumbnail-1/content'));
    expect(screen.queryByText('thumbnail-1')).not.toBeInTheDocument();
  });
});
