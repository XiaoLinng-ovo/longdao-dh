import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { CampaignMetricSummary, CampaignPerformanceReport, CampaignPerformanceItem } from '../../features/workspace/types';
import type { Order, AttributionRecord } from '@longdao/contracts';
import { CampaignPerformancePage } from './CampaignPerformancePage';

const campaign: CampaignPerformanceItem = {
  id: 'camp-1',
  name: '爆品增长计划',
  status: 'active',
  spend: 1000,
  storedGmv: 2200,
  orders: 12,
  netGmv: 2000,
  grossGmv: 2200,
  refundAmount: 200,
  refundRate: 0.0909,
  roi: 2,
  updatedAt: '2026-09-15T00:00:00.000Z',
};

const report: CampaignPerformanceReport = {
  workspaceId: 'ws-1',
  currency: 'CNY',
  timezone: 'Asia/Shanghai',
  generatedAt: '2026-09-15T08:00:00.000Z',
  summary: {
    spend: 1000,
    storedGmv: 2200,
    netGmv: 2000,
    grossGmv: 2200,
    refundAmount: 200,
    refundRate: 0.0909,
    orders: 12,
    roi: 2,
  },
  items: [campaign],
};

const order: Order = {
  id: 'order-1',
  workspaceId: 'ws-1',
  platform: 'douyin',
  externalOrderId: 'ext-1',
  productId: 'p1',
  campaignId: 'camp-1',
  amount: 199,
  currency: 'CNY',
  status: 'paid',
  refundAmount: 0,
  orderedAt: '2026-09-15T07:00:00.000Z',
  createdAt: '2026-09-15T07:00:00.000Z',
  updatedAt: '2026-09-15T07:00:00.000Z',
};

const campaignMetric: CampaignMetricSummary = {
  id: 'metric-1',
  campaignId: 'camp-1',
  periodStart: '2026-09-14',
  periodEnd: '2026-09-15',
  metrics: { impressions: 120000, clicks: 4300, orders: 210, gmv: 125000, spend: 21000, conversionRate: 0.0488 },
  source: 'douyin',
  status: 'realtime',
  capturedAt: '2026-09-15T08:10:00.000Z',
};

const attribution: AttributionRecord = {
  id: 'attr-1',
  workspaceId: 'ws-1',
  orderId: 'order-1',
  campaignId: 'camp-1',
  videoMaterialId: 'v1',
  clickWindowDays: 3,
  viewWindowDays: 1,
  attributionType: 'click',
  attributedAt: '2026-09-15T07:05:00.000Z',
  metadata: {},
  createdAt: '2026-09-15T07:05:00.000Z',
};

interface ClientOverrides {
  analytics?: Partial<PlatformDataClient['analytics']>;
  campaigns?: Partial<PlatformDataClient['campaigns']>;
  orders?: Partial<PlatformDataClient['orders']>;
}

function createClient(overrides: ClientOverrides = {}): PlatformDataClient {
  const analytics = {
    get: vi.fn().mockResolvedValue({}),
    campaignPerformance: vi.fn().mockResolvedValue(report),
    export: vi.fn().mockResolvedValue(''),
    aiCost: vi.fn().mockResolvedValue({ workspaceId: 'ws-1', generatedAt: '', summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] }),
    views: { list: vi.fn().mockResolvedValue([]), get: vi.fn(), save: vi.fn(), update: vi.fn(), remove: vi.fn() },
    ...overrides.analytics,
  } as PlatformDataClient['analytics'];
  const campaigns = {
    list: vi.fn().mockResolvedValue([]),
    orders: vi.fn().mockResolvedValue([order]),
    attributions: vi.fn().mockResolvedValue([attribution]),
    metrics: vi.fn().mockResolvedValue({ items: [campaignMetric], total: 1, pageInfo: { page: 1, pageSize: 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false } }),
    ...overrides.campaigns,
  } as PlatformDataClient['campaigns'];
  const orders = {
    list: vi.fn().mockResolvedValue([]),
    refund: vi.fn().mockResolvedValue({ ...order, status: 'refunded', refundAmount: order.amount, updatedAt: '2026-09-15T08:00:00.000Z' }),
    ...overrides.orders,
  } as PlatformDataClient['orders'];
  return { analytics, campaigns, orders } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <CampaignPerformancePage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('CampaignPerformancePage', () => {
  it('renders performance summary and campaign rows', async () => {
    renderPage(createClient());
    expect((await screen.findAllByText('爆品增长计划')).length).toBeGreaterThan(0);
    expect(screen.getByText('camp-1')).toBeInTheDocument();
    expect(screen.getAllByText('2.00').length).toBeGreaterThan(0);
  });

  it('shows order and attribution detail after selecting the first campaign', async () => {
    renderPage(createClient());
    await screen.findAllByText('爆品增长计划');
    await waitFor(() => expect(screen.getAllByText('order-1').length).toBeGreaterThan(0));

    fireEvent.change(screen.getByTestId('campaign.performance.mode'), { target: { value: 'attributions' } });
    await waitFor(() => expect(screen.getAllByText('attr-1').length).toBeGreaterThan(0));
    expect(screen.getByText('click')).toBeInTheDocument();
  });

  it('renders error state when performance cannot be loaded', async () => {
    const client = createClient({
      analytics: { campaignPerformance: vi.fn().mockRejectedValue(new Error('down')) },
    });
    renderPage(client);
    expect(await screen.findByRole('alert')).toHaveTextContent('计划绩效暂时无法加载');
  });

  it('shows campaign metric rows after switching to sync metrics', async () => {
    renderPage(createClient());
    await screen.findAllByText('爆品增长计划');
    fireEvent.change(screen.getByTestId('campaign.performance.mode'), { target: { value: 'metrics' } });
    await waitFor(() => expect(screen.getByText('120,000')).toBeInTheDocument());
    expect(screen.getByText('¥21,000.00')).toBeInTheDocument();
  });

  it('refunds a paid order from order detail', async () => {
    const refund = vi.fn().mockResolvedValue({ ...order, status: 'refunded', refundAmount: order.amount, updatedAt: '2026-09-15T08:00:00.000Z' });
    const client = createClient({ orders: { refund } });
    renderPage(client);

    await screen.findAllByText('爆品增长计划');
    const refundButton = await screen.findByRole('button', { name: '退款' });
    fireEvent.click(refundButton);

    await waitFor(() => expect(refund).toHaveBeenCalledWith('order-1', { status: 'refunded', refundAmount: 199 }));
  });
});