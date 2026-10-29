import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { WorkflowCenterPage } from './WorkflowCenterPage';
import type { Workflow, WorkflowStepRecord } from '@longdao/contracts';

const step: WorkflowStepRecord = {
  id: 'step-2',
  workflowId: 'wf-1',
  stepOrder: 2,
  stepType: 'adflow',
  status: 'running',
  inputRefs: {},
  outputRefs: {},
  errorCode: null,
  errorMessage: null,
  startedAt: '2026-09-15T00:01:00.000Z',
  completedAt: null,
  createdAt: '2026-09-15T00:00:00.000Z',
  updatedAt: '2026-09-15T00:10:00.000Z',
};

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
  steps: [step],
};

function createClient(): PlatformDataClient & { workflows: Record<string, ReturnType<typeof vi.fn>> } {
  const workflows = {
    list: vi.fn().mockResolvedValue([workflow]),
    get: vi.fn().mockResolvedValue(workflow),
    start: vi.fn().mockResolvedValue(workflow),
    create: vi.fn().mockImplementation(async (input) => ({ ...workflow, id: 'wf-created', type: input.type, productId: input.productId ?? null, videoId: input.videoId ?? null })),
    completeStep: vi.fn().mockResolvedValue(workflow),
    failStep: vi.fn().mockResolvedValue(workflow),
    skipStep: vi.fn().mockResolvedValue(workflow),
  };
  return { workflows } as unknown as PlatformDataClient & { workflows: Record<string, ReturnType<typeof vi.fn>> };
}

function renderPage(client: PlatformDataClient = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    client,
    ...render(<QueryClientProvider client={queryClient}><PlatformDataProvider client={client}><WorkflowCenterPage /></PlatformDataProvider></QueryClientProvider>),
  };
}

describe('WorkflowCenterPage', () => {
  it('renders workflow rows and detail steps', async () => {
    renderPage();
    await screen.findAllByText('wf-1');
    expect(screen.getAllByText('campaign-review').length).toBeGreaterThan(0);
    expect(screen.getAllByText('运行中').length).toBeGreaterThan(0);
    await screen.findByText('工作流详情');
    expect(screen.getAllByText('2. adflow').length).toBeGreaterThan(0);
    expect(screen.getByText('执行中')).toBeInTheDocument();
  });

  it('completes current step and refreshes', async () => {
    const { client } = renderPage();
    await screen.findByText('工作流详情');
    fireEvent.click(screen.getByRole('button', { name: '完成当前步骤' }));
    await waitFor(() => expect(client.workflows.completeStep).toHaveBeenCalledWith('step-2', { outputRefs: {} }));
  });

  it('creates and starts a new core-pipeline workflow', async () => {
    const { client } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '新建核心链路工作流' }));
    fireEvent.change(screen.getByLabelText('商品 ID（可选）'), { target: { value: 'p9' } });
    fireEvent.change(screen.getByLabelText('视频素材 ID（可选）'), { target: { value: 'v9' } });
    fireEvent.click(screen.getByRole('button', { name: '创建并启动' }));
    await waitFor(() => expect(client.workflows.create).toHaveBeenCalledWith(expect.objectContaining({
      type: 'core-pipeline',
      productId: 'p9',
      videoId: 'v9',
      steps: [
        { stepType: 'product' },
        { stepType: 'video' },
        { stepType: 'fission' },
        { stepType: 'adflow' },
      ],
    })));
    await waitFor(() => expect(client.workflows.start).toHaveBeenCalledWith('wf-created'));
  });

  it('renders empty state', async () => {
    const client = { workflows: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(null) } } as unknown as PlatformDataClient;
    renderPage(client);
    await screen.findByText('暂无工作流任务。');
  });
  it('keeps the created draft visible and reports a start failure', async () => {
    const client = createClient();
    vi.mocked(client.workflows.start).mockRejectedValue(new Error('unavailable'));
    renderPage(client);
    fireEvent.click(screen.getByRole('button', { name: '新建核心链路工作流' }));
    fireEvent.click(screen.getByRole('button', { name: '创建并启动' }));
    await screen.findByText('工作流草稿已创建，但启动失败。请在详情中重试启动。');
    expect(client.workflows.create).toHaveBeenCalledOnce();
  });

  it('links a running step to the module where work is performed', async () => {
    renderPage();
    expect(await screen.findByRole('link', { name: '前往当前步骤模块' })).toHaveAttribute('href', '/adflow');
  });
});
