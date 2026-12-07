import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { GenerationTasksPage } from './GenerationTasksPage';
import type { GenerationVersion, GenerationTask } from '../../features/workspace/types';
import { fissionBatchApi } from '../../services/fission-batch-api';
import { generationShotRetry } from '../../services/generation-shot-retry';
import { creativeRecoveryApi } from '../../services/creative-recovery-api';
vi.mock('./GenerationOutputSummary',()=>({GenerationOutputSummary:()=>null}));

const reviewApi=vi.hoisted(()=>({get:vi.fn(),save:vi.fn()}));
vi.mock('../appeals/AppealEntry',()=>({AppealEntry:()=>null}));
vi.mock('../../services/native-speech-review-api',()=>({nativeSpeechReviewApi:reviewApi}));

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

function renderPage(client: PlatformDataClient, entry = '/generation-tasks') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}><PlatformDataProvider client={client}>
        <GenerationTasksPage />
      </PlatformDataProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('GenerationTasksPage', () => {
  it('requires explicit risk acceptance before recovering an unknown creative request',async()=>{
    vi.spyOn(creativeRecoveryApi,'plan').mockResolvedValue({requestIds:['request-1']});
    const acknowledge=vi.spyOn(creativeRecoveryApi,'acknowledge').mockResolvedValue({});
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,type:'storyboard',status:'failed',errorCode:'CREATIVE_EXECUTION_UNKNOWN',parameters:{creativePolicyVersion:1}}])});
    renderPage(client);
    fireEvent.click(await screen.findByRole('button',{name:'重试'}));
    const dialog=await screen.findByRole('dialog',{name:'确认重新请求创意模型'});
    expect(dialog).toHaveTextContent('重复费用');
    const confirm=within(dialog).getByRole('button',{name:'授权重新请求'});
    expect(confirm).toBeDisabled();expect(client.generationTasks.retry).not.toHaveBeenCalled();expect(acknowledge).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(confirm);
    await waitFor(()=>expect(acknowledge).toHaveBeenCalledWith('t1',['request-1']));
    await waitFor(()=>expect(client.generationTasks.retry).toHaveBeenCalledWith('t1'));
  });
  it('cancelling creative recovery never authorizes or retries the request',async()=>{
    vi.spyOn(creativeRecoveryApi,'plan').mockResolvedValue({requestIds:['request-1']});
    const acknowledge=vi.spyOn(creativeRecoveryApi,'acknowledge').mockResolvedValue({});
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,type:'storyboard',status:'failed',errorCode:'AI_PROVIDER_TIMEOUT',parameters:{creativePolicyVersion:1}}])});
    renderPage(client);fireEvent.click(await screen.findByRole('button',{name:'重试'}));
    const dialog=await screen.findByRole('dialog',{name:'确认重新请求创意模型'});
    fireEvent.click(within(dialog).getByRole('button',{name:'取消'}));
    expect(acknowledge).not.toHaveBeenCalled();expect(client.generationTasks.retry).not.toHaveBeenCalled();
  });
  it('requires explicit fee confirmation before regenerating a terminal-failed standalone shot',async()=>{
    const plan={operationId:'retry-op',reusableShots:1,regenerateShots:1,resumeShots:0,downloadShots:0,newShots:0,legacySnapshot:false,shots:[{variantIndex:1,shotIndex:2,providerJobId:'old-job',action:'regenerate' as const}]};
    const planSpy=vi.spyOn(generationShotRetry,'plan').mockResolvedValue(plan);
    const commitSpy=vi.spyOn(generationShotRetry,'commit').mockResolvedValue({});
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,status:'failed',parameters:{renderMode:'ai-original'}}])});
    renderPage(client);fireEvent.click(await screen.findByRole('button',{name:'重试'}));
    const dialog=await screen.findByRole('dialog',{name:'确认重试失败片段'});
    expect(planSpy).toHaveBeenCalledWith('t1');expect(dialog).toHaveTextContent('可能再次产生算力费用');
    expect(commitSpy).not.toHaveBeenCalled();expect(client.generationTasks.retry).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(commitSpy).toHaveBeenCalledWith('t1','retry-op'));
    await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('opens saved shot previews even when the task has not failed',async()=>{
    HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    reviewApi.get.mockResolvedValue({taskId:'t1',status:'succeeded',shots:[{assetId:'shot1',variant:1,shot:1,url:'/api/v1/assets/shot1/content',receiptKey:null,expected:'',actual:'',verdict:'not-checked',canApprove:false,approval:null}]});
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,status:'succeeded',nativeShotsAvailable:true}])});
    const {container}=renderPage(client);
    fireEvent.click(await screen.findByRole('button',{name:'查看已生成镜头'}));
    await screen.findByRole('dialog');
    await waitFor(()=>expect(container.querySelector('video')?.getAttribute('src')).toBe('/api/v1/assets/shot1/content'));
    expect(screen.getByRole('button',{name:'恢复任务'})).toBeDisabled();
  });
  it.each(['ORIGINAL_NATIVE_SCRIPT_MISMATCH','ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'])('resumes %s through the batch confirmation flow after review',async errorCode=>{
    HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    reviewApi.get.mockResolvedValue({taskId:'t1',status:'failed',shots:[{assetId:'shot1',variant:1,shot:1,url:'/mock.mp4',receiptKey:'a'.repeat(64),expected:'保存内容',actual:'识别偏差',verdict:errorCode,canApprove:true,approval:null}]});
    reviewApi.save.mockResolvedValue({saved:true});
    const planSpy=vi.spyOn(fissionBatchApi,'plan').mockResolvedValue({operationId:'review-retry',stage:'retry',total:1,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[{itemId:'item1',stage:'render',variant:1}],skipped:[]});
    const commitSpy=vi.spyOn(fissionBatchApi,'commit').mockResolvedValue({operationId:'review-retry'} as never);
    const client=createClient({list:vi.fn().mockResolvedValue([{...task,status:'failed',errorCode,errorMessage:'需要核听',batchId:'batch1',batchItemId:'item1'}])});
    renderPage(client);fireEvent.click(await screen.findByRole('button',{name:'核听原声'}));
    await screen.findByText('保存内容');fireEvent.click(screen.getByRole('button',{name:'重新识别此镜头'}));await screen.findByText('复核操作已保存');
    expect(planSpy).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'恢复任务'}));
    await screen.findByText('确认恢复失败任务');expect(planSpy).toHaveBeenCalledWith('batch1','retry',['item1'],expect.any(String));
    expect(commitSpy).not.toHaveBeenCalled();expect(client.generationTasks.retry).not.toHaveBeenCalled();
  });
  it('opens the exact linked task without reading or mutating the first list page', async () => {
    const client = createClient({ get: vi.fn().mockResolvedValue({ ...task, id: 'outside-first-page', status: 'succeeded' }) });
    renderPage(client, '/generation-tasks?taskId=outside-first-page');
    await screen.findByText('outside-first-page');
    await screen.findByText('人工微调后的分镜');
    expect(client.generationTasks.get).toHaveBeenCalledWith('outside-first-page');
    expect(client.generationTasks.versions).toHaveBeenCalledWith('outside-first-page');
    expect(client.generationTasks.list).not.toHaveBeenCalled();
    expect(client.generationTasks.cancel).not.toHaveBeenCalled();
    expect(client.generationTasks.retry).not.toHaveBeenCalled();
  });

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
    expect(screen.getByText('排队中', {selector: 'span.tag'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(client.generationTasks.cancel).toHaveBeenCalledWith('t1'));
  });

  it('renders generation tasks and supports retry for failed tasks', async () => {
    const client = createClient({
      list: vi.fn().mockResolvedValue([{ ...task, status: 'failed', progress: 100 }]),
    });
    renderPage(client);
    await screen.findByText('t1');
    expect(screen.getByText('失败', {selector: 'span.tag'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(client.generationTasks.retry).toHaveBeenCalledWith('t1'));
  });

  it('shows the failed attempt configuration separately from a later configuration update', async () => {
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{
      ...task, status: 'failed', errorCode: 'VIDEO_PROVIDER_HTTP_ERROR', errorMessage: '视频服务返回 HTTP 403',
      videoAttempt: { model: 'old-video-model', sourceName: '视频连接', sourceRevision: 3, stage: 'submit', httpStatus: 403, upstreamRequestId: 'req-attempt-123' },
      videoConfigurationUpdated: true,
    }]) }));
    await screen.findByRole('alert');
    expect(screen.queryByText(/old-video-model|req-attempt-123/)).not.toBeInTheDocument();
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
    const dialog = await screen.findByRole('dialog', { name: '确认恢复失败任务' });
    expect(dialog).toHaveTextContent('是否继续恢复失败任务？');
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeEnabled();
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

  it('shows a safe summary instead of technical errors in the error list', async () => {
    const id = '219570b1-8538-43c5-b658-14d6fc904c9f';
    renderPage(createClient({ list: vi.fn().mockResolvedValue([{ ...task, id, status: 'failed', errorMessage: '生成失败' }]) }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).queryByText(id)).not.toBeInTheDocument();
    expect(within(alert).getByText(/任务未完成/)).toBeVisible();
  });

  it('hides model, prompt and cost columns in the task list without leaving empty cells', async () => {
    renderPage(createClient());
    await screen.findByText('t1');
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(header => header.textContent)).toEqual([
      '商品 / 视频', '类型', '状态', '进度', '结果', '更新时间', '操作',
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
