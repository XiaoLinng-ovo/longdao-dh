import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { GenerationTasksPage } from './GenerationTasksPage';
import type { GenerationVersion, GenerationTask } from '../../features/workspace/types';

const task: GenerationTask = {
  id: 't1', type: 'batch-fission', status: 'queued', progress: 0,
  productId: '', videoId: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  provider: 'private-provider', model: 'private-generation-model', promptVersion: 'private-prompt', costAmount: 12.34, costCurrency: 'CNY',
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

  it('keeps full UUIDs in their own column and displays readable task types', async () => {
    const id = '219570b1-8538-43c5-b658-14d6fc904c9f';
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{ ...task, id, type: 'frame-analysis' }]) }));
    const identifier = await screen.findByText(id);
    expect(identifier).toHaveClass('generation-task-id');
    expect(identifier).toHaveAttribute('title', id);
    const row = identifier.closest('tr')!;
    expect(row.children[0]).toContainElement(identifier);
    expect(within(row.children[1] as HTMLElement).getByText('镜头拆解')).toHaveAttribute('title', 'frame-analysis');
    expect(screen.getByRole('table')).toHaveClass('generation-task-table');
    expect(screen.getByRole('table').querySelectorAll('col')).toHaveLength(8);
  });

  it('hides model, prompt and cost columns in the task list without leaving empty cells', async () => {
    renderPage(createClient());
    await screen.findByText('t1');
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(header => header.textContent)).toEqual([
      '任务 ID', '类型', '状态', '进度', '商品 / 素材', '输出资产', '更新时间', '操作',
    ]);
    expect(within(table).getAllByRole('row')[1].children).toHaveLength(8);
    for (const text of ['private-provider', 'private-generation-model', 'private-prompt', '12.34 CNY']) {
      expect(screen.queryByText(text, { exact: false })).not.toBeInTheDocument();
    }
  });

  it('shows version history with origin and analysis, without model, prompt or cost columns', async () => {
    const client = createClient();
    renderPage(client);
    await screen.findByText('t1');
    fireEvent.click(screen.getByRole('button', { name: '查看版本' }));
    await waitFor(() => expect(client.generationTasks.versions).toHaveBeenCalledWith('t1'));
    expect(await screen.findByText('人工微调')).toBeInTheDocument();
    expect(screen.getByText('人工微调钩子')).toBeInTheDocument();
    expect(screen.getByText('人工微调后的分镜')).toBeInTheDocument();
    expect(screen.queryByText('0.018')).not.toBeInTheDocument();
    expect(screen.queryByText('gpt-4o-mini-mock', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText('storyboard-v2')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '模型 / Prompt' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '成本' })).not.toBeInTheDocument();
    const history = screen.getAllByRole('table')[1];
    expect(within(history).getAllByRole('columnheader')).toHaveLength(5);
    expect(history.closest('.run-version-row')?.firstElementChild).toHaveAttribute('colspan', '8');
    expect(screen.getByText('v2')).toBeInTheDocument();
  });
});
