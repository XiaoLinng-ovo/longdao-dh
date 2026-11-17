import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { GenerationTasksPage } from './GenerationTasksPage';
import type { GenerationVersion, GenerationTask } from '../../features/workspace/types';
import { fissionBatchApi } from '../../services/fission-batch-api';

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

  afterEach(() => {
    vi.unstubAllGlobals();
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

  it('shows the failed attempt configuration separately from a later configuration update', async () => {
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{
      ...task, status: 'failed', errorCode: 'VIDEO_PROVIDER_HTTP_ERROR', errorMessage: '视频服务返回 HTTP 403',
      videoAttempt: { model: 'old-video-model', sourceName: '视频连接', sourceRevision: 3, stage: 'submit', httpStatus: 403, upstreamRequestId: 'req-attempt-123' },
      videoConfigurationUpdated: true,
    }]) }));
    expect(await screen.findByText(/视频模型：old-video-model/)).toHaveTextContent('视频连接 · v3 · 阶段：提交 · HTTP 403 · 请求号 req-attempt-123');
    expect(screen.getByText('此错误发生后视频配置已有更新，历史失败不代表新配置的执行结果。')).toBeVisible();
  });

  it('plans and confirms a batch retry instead of calling the ordinary retry endpoint', async () => {
    const plan = {
      operationId: 'op1', stage: 'retry' as const, total: 0, durationSeconds: 0, maxCredits: 0, available: null,
      committed: false, specs: [{ itemId: 'item1', stage: 'analysis', variant: 0 }], skipped: [],
    };
    const planSpy = vi.spyOn(fissionBatchApi, 'plan').mockResolvedValue(plan);
    const commitSpy = vi.spyOn(fissionBatchApi, 'commit').mockResolvedValue({} as never);
    const client = createClient({
      list: vi.fn().mockResolvedValue([{ ...task, status: 'failed', batchId: 'batch1', batchItemId: 'item1' }]),
    });
    renderPage(client);
    await screen.findByText('t1');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('dialog', { name: '确认恢复失败任务' });
    expect(planSpy).toHaveBeenCalledWith('batch1', 'retry', ['item1'], expect.any(String));
    expect(client.generationTasks.retry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认并开始' }));
    await waitFor(() => expect(commitSpy).toHaveBeenCalledWith('batch1', 'op1'));
  });

  it('keeps tasks from deleted batches visible without allowing retries', async () => {
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,status:'failed',batchId:'batch1',batchItemId:'item1',batchDeleted:true}])});
    renderPage(client);
    await screen.findByText('t1');
    expect(screen.getByRole('button',{name:'重试'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'查看版本'})).toBeEnabled();
  });

  it('shows the batch retry planning error returned by the server', async () => {
    vi.spyOn(fissionBatchApi, 'plan').mockRejectedValue(new Error('该素材已有进行中的任务'));
    const client = createClient({
      list: vi.fn().mockResolvedValue([{ ...task, status: 'failed', batchId: 'batch1', batchItemId: 'item1' }]),
    });
    renderPage(client);
    await screen.findByText('t1');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('status')).toHaveTextContent('该素材已有进行中的任务');
  });

  it('shows the blocked reason instead of an empty retry confirmation', async () => {
    vi.spyOn(fissionBatchApi,'plan').mockResolvedValue({operationId:'empty',stage:'retry',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[],skipped:[{itemId:'item1',reason:'镜头提交结果不明确，请联系管理员核对'}]});
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,status:'failed',batchId:'batch1',batchItemId:'item1'}])});
    renderPage(client);await screen.findByText('t1');fireEvent.click(screen.getByRole('button',{name:'重试'}));
    expect(await screen.findByRole('status')).toHaveTextContent('镜头提交结果不明确');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(client.generationTasks.retry).not.toHaveBeenCalled();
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

  it('displays complete UUIDs with copy controls and readable task types', async () => {
    const id = '219570b1-8538-43c5-b658-14d6fc904c9f';
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{ ...task, id, type: 'frame-analysis' }]) }));
    const identifier = await screen.findByText(id);
    expect(identifier).toHaveClass('generation-task-id');
    expect(screen.getByRole('button', { name: `复制任务 ID：${id}` })).toHaveAttribute('title', '复制任务 ID');
    expect(screen.queryByText('219570b1...4c9f')).not.toBeInTheDocument();
    const row = identifier.closest('tr')!;
    expect(row.children[0]).toContainElement(identifier);
    expect(within(row.children[1] as HTMLElement).getByText('镜头拆解')).toHaveAttribute('title', 'frame-analysis');
    expect(screen.getByRole('table')).toHaveClass('generation-task-table');
    expect(screen.getByRole('table').querySelectorAll('col')).toHaveLength(7);
  });

  it('copies the entire task ID and confirms success', async () => {
    const id = '219570b1-8538-43c5-b658-14d6fc904c9f';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{ ...task, id }]) }));
    fireEvent.click(await screen.findByRole('button', { name: `复制任务 ID：${id}` }));
    expect(await screen.findByRole('status')).toHaveTextContent('已复制');
    expect(writeText).toHaveBeenCalledWith(id);
  });

  it.each([true, false])('handles copy failure with clipboard available: %s', async (available) => {
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
    vi.stubGlobal('navigator', available ? { clipboard: { writeText } } : {});
    renderPage(createClient());
    fireEvent.click(await screen.findByRole('button', { name: '复制任务 ID：t1' }));
    expect(await screen.findByRole('status')).toHaveTextContent('复制失败，请选择完整 ID 手动复制');
    expect(screen.getByText('t1')).toBeInTheDocument();
  });

  it('keeps complete task IDs in the error list', async () => {
    const id = '219570b1-8538-43c5-b658-14d6fc904c9f';
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{ ...task, id, status: 'failed', errorMessage: '生成失败' }]) }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(id)).toHaveClass('generation-error-id');
  });

  it('hides model, prompt and cost columns in the task list without leaving empty cells', async () => {
    renderPage(createClient());
    await screen.findByText('t1');
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(header => header.textContent)).toEqual([
      '任务 ID', '类型', '状态', '进度', '输出资产', '更新时间', '操作',
    ]);
    expect(within(table).getAllByRole('row')[1].children).toHaveLength(7);
    for (const text of ['private-provider', 'private-generation-model', 'private-prompt', '12.34 CNY']) {
      expect(screen.queryByText(text, { exact: false })).not.toBeInTheDocument();
    }
  });

  it('shows version history with origin and analysis, without model, prompt or cost columns', async () => {
    const client = createClient({ list: vi.fn().mockResolvedValue([{ ...task, productId: 'product-reference', videoId: 'material-reference' }]) });
    renderPage(client);
    await screen.findByText('t1');
    expect(screen.queryByText('product-reference')).not.toBeInTheDocument();
    expect(screen.queryByText('material-reference')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '商品 / 素材' })).not.toBeInTheDocument();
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
    expect(history.closest('.run-version-row')?.firstElementChild).toHaveAttribute('colspan', '7');
    expect(screen.getByText('product-reference')).toBeInTheDocument();
    expect(screen.getByText('material-reference')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起版本' }));
    expect(screen.queryByText('product-reference')).not.toBeInTheDocument();
    expect(screen.queryByText('material-reference')).not.toBeInTheDocument();
  });
});
