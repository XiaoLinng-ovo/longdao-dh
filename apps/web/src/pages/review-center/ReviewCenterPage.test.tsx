import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { RoleProvider } from '../../features/auth/useRole';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { ReviewCenterPage } from './ReviewCenterPage';
import type { AiCostReport, CampaignSummary, ReviewSummary, VideoMaterial } from '../../features/workspace/types';

const summary: ReviewSummary = {
  categories: [
    { type: 'video', count: 2 },
    { type: 'campaign', count: 1 },
    { type: 'generation', count: 3 },
  ],
  total: 6,
  generatedAt: '2026-09-15T00:00:00.000Z',
};

const aiCost: AiCostReport = {
  workspaceId: 'ws-1',
  generatedAt: '2026-09-15T00:00:00.000Z',
  summary: { totalTasks: 10, totalSucceeded: 8, totalFailed: 2, totalCostAmount: 12.5, currency: 'CNY' },
  items: [{ provider: 'openai', model: 'gpt-4', promptVersion: 'v3', tasks: 10, succeeded: 8, failed: 2, costAmount: 12.5, costCurrency: 'CNY' }],
};

const videos: VideoMaterial[] = [
  { id: 'v1', productId: 'p1', title: '黄皮腮红怎么选？这块真的显白', creatorName: '小敏的美妆日记', platform: '抖音', reviewStatus: 'pending', views: 3800000, conversionRate: 8.9, durationSeconds: 42 },
  { id: 'v3', productId: 'p3', title: '防晒伞测评：真的能降温吗', creatorName: '户外研究所', platform: '小红书', reviewStatus: 'pending', views: 1800000, conversionRate: 6.4, durationSeconds: 62 },
];

const campaigns: CampaignSummary[] = [
  { id: 'campaign-review-1', productId: 'p1', videoId: 'v1', status: 'pending_review', budget: 68000 },
];

function createClient(): PlatformDataClient {
  return {
    reviews: {
      summary: vi.fn().mockResolvedValue(summary),
      listVideos: vi.fn().mockResolvedValue(videos),
      approveVideo: vi.fn().mockResolvedValue(videos[0]),
      rejectVideo: vi.fn().mockResolvedValue({ ...videos[0], reviewStatus: 'rejected' }),
      listCampaigns: vi.fn().mockResolvedValue(campaigns),
      approveCampaign: vi.fn().mockResolvedValue({ ...campaigns[0], status: 'approved' }),
      rejectCampaign: vi.fn().mockResolvedValue({ ...campaigns[0], status: 'rejected' }),
    },
    analytics: { aiCost: vi.fn().mockResolvedValue(aiCost) },
  } as unknown as PlatformDataClient;
}

function renderPage(initialRole = 'platform_admin' as const) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <RoleProvider initialRole={initialRole}>
        <PlatformDataProvider client={createClient()}>
          <ReviewCenterPage />
        </PlatformDataProvider>
      </RoleProvider>
    </QueryClientProvider>,
  );
}

describe('ReviewCenterPage', () => {
  it('renders review summary, review queues and ai cost data', async () => {
    renderPage();
    await screen.findByText('视频素材审核');
    expect(screen.getByText('待处理总数')).toBeInTheDocument();
    expect(await screen.findByText('黄皮腮红怎么选？这块真的显白')).toBeInTheDocument();
    expect(screen.getByText('campaign-review-1')).toBeInTheDocument();
    expect(screen.getByText('gpt-4')).toBeInTheDocument();
    expect(screen.getAllByText('通过').length).toBeGreaterThan(0);
  });

  it('renders empty AI cost state', async () => {
    const client = {
      reviews: {
        summary: vi.fn().mockResolvedValue({ categories: [], total: 0 }),
        listVideos: vi.fn().mockResolvedValue([]),
        approveVideo: vi.fn(),
        rejectVideo: vi.fn(),
        listCampaigns: vi.fn().mockResolvedValue([]),
        approveCampaign: vi.fn(),
        rejectCampaign: vi.fn(),
      },
      analytics: { aiCost: vi.fn().mockResolvedValue({ workspaceId: 'ws-1', generatedAt: 'now', summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] }) },
    } as unknown as PlatformDataClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <RoleProvider initialRole="platform_admin">
          <PlatformDataProvider client={client}>
            <ReviewCenterPage />
          </PlatformDataProvider>
        </RoleProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('暂无 AI 成本数据');
    expect(screen.getByText('暂无待审核视频素材')).toBeInTheDocument();
    expect(screen.getByText('暂无待审核投流计划')).toBeInTheDocument();
  });
});
