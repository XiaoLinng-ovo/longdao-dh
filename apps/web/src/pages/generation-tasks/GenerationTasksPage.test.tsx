import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { GenerationTasksPage } from './GenerationTasksPage';
import type { GenerationVersion, GenerationTask } from '../../features/workspace/types';

const task: GenerationTask = {
  id: 't1', type: 'batch-fission', status: 'queued', progress: 0,
  productId: '', videoId: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

const manualVersion: GenerationVersion = {
  id: 'v2',
  taskId: 't1',
  version: 2,
  origin: 'manual-edit',
  provider: 'mock-openai',
  model: 'gpt-4o-mini-mock',
  promptVersion: 'storyboard-v2',
  inputAssetIds: [],
  outputAssetIds: [],
  parameters: {
    aiStructuredOutput: { title: '人工微调后的分镜' },
    upstreamAnalysis: { hook: '人工微调钩子' },
  },
  cost: 0.018,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function createClient(overrides: Partial<PlatformDataClient['generationTasks']> = {}): PlatformDataClient {
  const generationTasks = {
    list: vi.fn().mockResolvedValue([task]),
    get: vi.fn(),
    versions: vi.fn().mockResolvedValue([manualVersion]),
    createVersion: vi.fn(),
    cancel: vi.fn().mockResolvedValue({ ...task, status: 'cancelled' }),
    retry: vi.fn().mockResolvedValue({ ...task, status: 'queued' }),
    ...overrides,
  } as PlatformDataClient['generationTasks'];

  return { generationTasks } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <GenerationTasksPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('GenerationTasksPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders generation tasks and supports cancel for queued tasks', async () => {
    const client = createClient();
    renderPage(client);
    await screen.findByText('t1');
    expect(screen.getByText('queued')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(client.generationTasks.cancel).toHaveBeenCalledWith('t1'));
  });

  it('renders generation tasks and supports retry for failed tasks', async () => {
    const client = createClient({
      list: vi.fn().mockResolvedValue([{ ...task, status: 'failed', progress: 100 }]),
    });
    renderPage(client);
    await screen.findByText('t1');
    expect(screen.getByText('failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(client.generationTasks.retry).toHaveBeenCalledWith('t1'));
  });

  it('passes type and status filters to the list query', async () => {
    const client = createClient();
    renderPage(client);
    await screen.findByText('t1');
    fireEvent.change(screen.getByTestId('generation.filter.type'), { target: { value: 'batch-fission' } });
    await waitFor(() => expect(client.generationTasks.list).toHaveBeenCalledWith(expect.objectContaining({ type: 'batch-fission', page: 1 })));
    fireEvent.change(screen.getByTestId('generation.filter.status'), { target: { value: 'queued' } });
    await waitFor(() => expect(client.generationTasks.list).toHaveBeenCalledWith(expect.objectContaining({ type: 'batch-fission', status: 'queued', page: 1 })));
  });

  it('shows version history with origin, upstream analysis and cost', async () => {
    const client = createClient();
    renderPage(client);
    await screen.findByText('t1');
    fireEvent.click(screen.getByRole('button', { name: '查看版本' }));
    await waitFor(() => expect(client.generationTasks.versions).toHaveBeenCalledWith('t1'));
    expect(await screen.findByText('人工微调')).toBeInTheDocument();
    expect(screen.getByText('人工微调钩子')).toBeInTheDocument();
    expect(screen.getByText('人工微调后的分镜')).toBeInTheDocument();
    expect(screen.getByText('0.018')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
  });
});
