import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { ReviewCenterPage } from './ReviewCenterPage';
import type { AiCostReport, ReviewSummary } from '../../features/workspace/types';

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

function createClient(): PlatformDataClient {
  return {
    reviews: { summary: vi.fn().mockResolvedValue(summary) },
    analytics: { aiCost: vi.fn().mockResolvedValue(aiCost) },
  } as unknown as PlatformDataClient;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={createClient()}><ReviewCenterPage /></PlatformDataProvider></QueryClientProvider>);
}

describe('ReviewCenterPage', () => {
  it('renders review summary and ai cost data', async () => {
    renderPage();
    await screen.findByText('视频素材审核');
    expect(await screen.findAllByText('2')).toHaveLength(3);
    expect(screen.getByText('视频素材审核')).toBeInTheDocument();
    expect(screen.getByText('待处理总数')).toBeInTheDocument();
    expect(screen.getByText('gpt-4')).toBeInTheDocument();
    expect(screen.getAllByText('¥12.50').length).toBeGreaterThanOrEqual(1);
  });

  it('renders empty AI cost state', async () => {
    const client = {
      reviews: { summary: vi.fn().mockResolvedValue({ categories: [], total: 0 }) },
      analytics: { aiCost: vi.fn().mockResolvedValue({ workspaceId: 'ws-1', generatedAt: 'now', summary: { totalTasks: 0, totalSucceeded: 0, totalFailed: 0, totalCostAmount: 0, currency: 'CNY' }, items: [] }) },
    } as unknown as PlatformDataClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={client}><ReviewCenterPage /></PlatformDataProvider></QueryClientProvider>);
    await screen.findByText('暂无 AI 成本数据');
  });
});
