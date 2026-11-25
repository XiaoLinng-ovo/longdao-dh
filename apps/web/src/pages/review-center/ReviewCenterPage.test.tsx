import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RoleProvider } from '../../features/auth/useRole';
import type { Role } from '../../features/auth/roles';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { ReviewCenterPage } from './ReviewCenterPage';
import type { AiCostReport, CampaignSummary, GenerationTask, ReviewSummary } from '../../features/workspace/types';

const mocks = vi.hoisted(() => ({
  advertisingEnabled: false,
  cancel: vi.fn().mockResolvedValue({}),
  retry: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../app/module-visibility', () => ({ get advertisingEnabled() { return mocks.advertisingEnabled; } }));
vi.mock('../../services/api-client', () => ({ apiMode: 'mock', apiBaseUrl: '', apiClient: { generationTasks: { cancel: mocks.cancel, retry: mocks.retry } } }));

const summary: ReviewSummary = {
  categories: [
    { type: 'video', count: 2690 },
    { type: 'campaign', count: 1 },
    { type: 'generation', count: 2 },
  ],
  total: 2693,
};
const aiCost: AiCostReport = {
  workspaceId: 'ws-1',
  generatedAt: '2026-09-15T00:00:00.000Z',
  summary: { totalTasks: 10, totalSucceeded: 8, totalFailed: 2, totalCostAmount: 12.5, currency: 'CNY' },
  items: [{ provider: 'openai', model: 'gpt-4', promptVersion: 'v3', tasks: 10, succeeded: 8, failed: 2, costAmount: 12.5, costCurrency: 'CNY' }],
};
const campaigns: CampaignSummary[] = [
  { id: 'campaign-review-1', productId: 'p1', videoId: 'v1', status: 'pending_review', budget: 68000 },
];
const tasks: GenerationTask[] = [
  { id: 'queued-task', type: 'batch-fission', status: 'queued', progress: 0, productId: 'p1', videoId: 'v1', createdAt: 'now', updatedAt: 'now' },
  { id: 'failed-task', type: 'batch-fission', status: 'failed', progress: 20, productId: 'p1', videoId: 'v1', createdAt: 'now', updatedAt: 'now', errorMessage: '供应商超时' },
];

function createClient(): PlatformDataClient {
  return {
    reviews: {
      summary: vi.fn().mockResolvedValue(summary),
      listVideos: vi.fn().mockResolvedValue([]),
      approveVideo: vi.fn(),
      rejectVideo: vi.fn(),
      listCampaigns: vi.fn().mockResolvedValue(campaigns),
      listGenerations: vi.fn().mockResolvedValue([]),
      approveCampaign: vi.fn().mockResolvedValue({ ...campaigns[0], status: 'ready' }),
      rejectCampaign: vi.fn().mockResolvedValue({ ...campaigns[0], status: 'rejected' }),
    },
    analytics: { aiCost: vi.fn().mockResolvedValue(aiCost) },
  } as unknown as PlatformDataClient;
}
function renderPage(initialRole: Role = 'platform_admin', client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, queryClient, ...render(
    <QueryClientProvider client={queryClient}>
      <RoleProvider initialRole={initialRole}>
        <PlatformDataProvider client={client}>
          <ReviewCenterPage />
        </PlatformDataProvider>
      </RoleProvider>
    </QueryClientProvider>,
  ) };
}

beforeEach(() => {
  mocks.advertisingEnabled = false;
  vi.clearAllMocks();
});
describe('ReviewCenterPage', () => {
  it('shows tasks and costs without requesting or displaying manual video and generation approvals', async () => {
    const { client } = renderPage();
    expect(screen.getByRole('heading', { name: '生成任务与 AI 成本分析' })).toBeInTheDocument();
    expect(await screen.findByText('gpt-4')).toBeInTheDocument();
    expect(screen.getByText('生成任务运行监控')).toBeInTheDocument();
    for (const label of ['视频素材审核', '生成任务审核', '待处理总数', '待审核投流计划']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '驳回' })).not.toBeInTheDocument();
    expect(client.reviews.summary).not.toHaveBeenCalled();
    expect(client.reviews.listVideos).not.toHaveBeenCalled();
    expect(client.reviews.listCampaigns).not.toHaveBeenCalled();
    expect(client.reviews.listGenerations).toHaveBeenCalled();
  });

  it('renders empty task and cost states', async () => {
    const client = createClient();
    vi.mocked(client.analytics.aiCost).mockResolvedValue({ ...aiCost, summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] });
    renderPage('platform_admin', client);
    expect(await screen.findByText('暂无 AI 成本数据')).toBeInTheDocument();
    expect(screen.getByText('暂无待处理的生成任务')).toBeInTheDocument();
    expect(screen.queryByText('暂无待审核视频素材')).not.toBeInTheDocument();
  });

  it('routes original video retries through task confirmation instead of direct retry', async () => {
    const client=createClient();
    vi.mocked(client.reviews.listGenerations).mockResolvedValue([{...tasks[1],parameters:{renderMode:'ai-original'}}]);
    renderPage('platform_admin',client);
    const link=await screen.findByRole('link',{name:'查看并重试'});
    expect(link).toHaveAttribute('href','/generation-tasks?taskId=failed-task');
    expect(screen.queryByRole('button',{name:'重试'})).not.toBeInTheDocument();
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it('retains cancel and retry controls for generation tasks', async () => {
    const client = createClient();
    vi.mocked(client.reviews.listGenerations).mockResolvedValue(tasks);
    const { queryClient } = renderPage('platform_admin', client);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByText('queued-task');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(mocks.cancel).toHaveBeenCalledWith('queued-task');
      expect(mocks.retry).toHaveBeenCalledWith('failed-task');
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['platform-data', 'review-generations'] });
    });
    expect(screen.getByText('供应商超时')).toBeInTheDocument();
  });

  it('preserves campaign approval and excludes legacy video and generation counts', async () => {
    mocks.advertisingEnabled = true;
    const { client, queryClient } = renderPage();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByText('campaign-review-1');
    const total = screen.getByText('待处理总数').parentElement!;
    expect(within(total).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('2693')).not.toBeInTheDocument();
    expect(screen.queryByText('视频素材审核')).not.toBeInTheDocument();
    expect(screen.queryByText('生成任务审核')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '通过' }));
    await waitFor(() => {
      expect(client.reviews.approveCampaign).toHaveBeenCalledWith('campaign-review-1');
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['platform-data', 'review-campaigns'] });
    });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('预算不合理');
    fireEvent.click(screen.getByRole('button', { name: '驳回' }));
    await waitFor(() => expect(client.reviews.rejectCampaign).toHaveBeenCalledWith('campaign-review-1', '预算不合理'));
    prompt.mockRestore();
    expect(client.reviews.listVideos).not.toHaveBeenCalled();
    expect(client.reviews.approveVideo).not.toHaveBeenCalled();
    expect(client.reviews.rejectVideo).not.toHaveBeenCalled();
  });

  it('does not expose campaign approval commands to read-only roles', async () => {
    mocks.advertisingEnabled = true;
    const { client } = renderPage('brand_operator');
    await screen.findByText('campaign-review-1');
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '驳回' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '撤回审核' })).not.toBeInTheDocument();
    expect(client.reviews.approveCampaign).not.toHaveBeenCalled();
  });
});
