import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { WorkflowCenterPage } from './WorkflowCenterPage';
import type { Workflow } from '@longdao/contracts';

const workflow: Workflow = {
  id: 'wf-1',
  workspaceId: 'ws-1',
  type: 'campaign-review',
  status: 'running',
  currentStepId: 'step-2',
  productId: 'p1',
  videoId: 'v1',
  campaignId: 'c1',
  createdBy: 'user-1',
  createdAt: '2026-09-15T00:00:00.000Z',
  updatedAt: '2026-09-15T00:10:00.000Z',
};

function createClient(): PlatformDataClient {
  const workflows = {
    list: vi.fn().mockResolvedValue([workflow]),
  };
  return { workflows } as unknown as PlatformDataClient;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={createClient()}><WorkflowCenterPage /></PlatformDataProvider></QueryClientProvider>);
}

describe('WorkflowCenterPage', () => {
  it('renders workflow rows', async () => {
    renderPage();
    await screen.findByText('wf-1');
    expect(screen.getByText('campaign-review')).toBeInTheDocument();
    expect(screen.getByText('运行中')).toBeInTheDocument();
    expect(screen.getByText('step-2')).toBeInTheDocument();
  });

  it('renders empty state', async () => {
    const client = { workflows: { list: vi.fn().mockResolvedValue([]) } } as unknown as PlatformDataClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={client}><WorkflowCenterPage /></PlatformDataProvider></QueryClientProvider>);
    await screen.findByText('暂无工作流任务。');
  });
});
