import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { defaultPersistedWorkflow } from './types';

const source = { id: 'buyin-source-video', productId: 'buyin-product-123', title: '采集的带货素材',
  creatorName: '达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0,
  sourceUrl: 'https://www.douyin.com/video/123', downloadStatus: 'link_only' };
const productId = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({ getSource: vi.fn(), create: vi.fn(), get: vi.fn(), versions: vi.fn(), materials: [] as unknown[] }));
vi.mock('../services/fission-pipeline-api', async importOriginal => ({ ...await importOriginal<typeof import('../services/fission-pipeline-api')>(), fissionPipelineApi: { request: vi.fn(async () => ({
  configId: '', transcriptionModel: 'whisper-fixture', speechModel: 'tts-fixture', voice: 'alloy', connections: [], canEdit: true,
})), diagnostic: vi.fn(async () => ({ ready: true, message: '就绪', models: [], voices: [] })) }, originalFissionApi: { request: vi.fn(async (path: string) => path.includes('video-config') ? { configId: 'fixture-connection', model: 'fixture-video', size: '720x1280', connections: [], canEdit: true } : path.includes('download-url') ? { url: 'https://media.example/product.png' } : { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['image1'], revision: 'confirmed-revision' }), uploadImage: vi.fn() } }));

vi.mock('../services/api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api-client')>(),
  apiMode: 'server',
  apiClient: { videos: { getFissionSource: mocks.getSource }, content: { generate: vi.fn() },
    generationTasks: { create: mocks.create, get: mocks.get, versions: mocks.versions } },
}));
vi.mock('../services/data/query-hooks', () => ({
  dataQueryKeys: { all: ['platform-data'], videoMaterials: () => ['platform-data', 'video-materials'] },
  useVideoMaterialsQuery: () => ({ data: mocks.materials }),
}));
vi.mock('../pages/content-fission/FissionBatchWorkspace', () => ({ FissionBatchWorkspace: () => <h2>批量裂变工作台</h2> }));
const { FissionRoute, SingleFissionRoute } = await import('./routes');

describe('素材确认到裂变分析', () => {
  it.each([{ selectedVideoIds: [] }, { selectedVideoIds: ['old-source'] }])('侧边栏直接进入时保留裂变入口，不根据选择 $selectedVideoIds 自动新建或跳转记录', async ({ selectedVideoIds }) => {
    render(<MemoryRouter initialEntries={['/content-fission']}><Routes>
      <Route path="/content-fission" element={<FissionRoute state={{...defaultPersistedWorkflow,selectedVideoIds}} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()} />} />
      <Route path="/creation-history" element={<h2>继续已有创作</h2>} />
    </Routes></MemoryRouter>);
    expect(await screen.findByRole('heading',{name:'裂变短视频'})).toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'继续已有创作'})).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:'选择商品'})).toHaveAttribute('href','/product-selection');
    expect(screen.getByRole('link',{name:'选择视频素材'})).toHaveAttribute('href','/video-materials');
    expect(screen.getByRole('link',{name:'查看创作记录'})).toHaveAttribute('href','/creation-history');
    expect(screen.queryByRole('heading',{name:'批量裂变工作台'})).not.toBeInTheDocument();
  });
  it('历史深链接不依赖当前选品，直接打开原任务', async () => {
    render(<MemoryRouter initialEntries={['/content-fission/batches/saved-batch']}><Routes>
      <Route path="/content-fission/batches/:batchId" element={<FissionRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()} />} />
      <Route path="/creation-history" element={<h2>不应重新跳转记录</h2>} />
    </Routes></MemoryRouter>);
    expect(await screen.findByRole('heading',{name:'批量裂变工作台'})).toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'不应重新跳转记录'})).not.toBeInTheDocument();
  });
  it('真实服务路由使用批量工作台，保留单条兼容流程', async () => {
    render(<MemoryRouter initialEntries={[{pathname:'/content-fission',state:{newCreation:true}}]}><FissionRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: '批量裂变工作台' })).toBeInTheDocument();
  });
  it('单条成片和批量成片均可预览，排除其他任务和商品的旧结果', async () => {
    mocks.getSource.mockResolvedValue({ material: source, productId });
    const material = { ...source, productId, assetId: 'asset-1', id: 'single-video', title: '单条真实成片', generationTaskId: 'single-task', sourceUrl: 'https://media.example/single.mp4', mediaRendered: true, reviewStatus: 'pending' };
    mocks.materials = [material, { ...material, id: 'batch-video', title: '批量真实成片', generationTaskId: 'batch-task' },
      { ...material, id: 'old-video', title: '旧任务不展示', generationTaskId: 'old-task' },
      { ...material, id: 'wrong-product', title: '其他商品不展示', productId: 'other-product' }];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}><MemoryRouter><SingleFissionRoute state={{ ...defaultPersistedWorkflow,
      selectedProductIds: [productId], selectedVideoIds: [source.id], fission: { ...defaultPersistedWorkflow.fission,
        sourceVideoId: source.id, sourceProductId: productId, productVideoTaskId: 'single-task', batchTaskId: 'batch-task', renderMode: 'source-remix' } }}
      patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()} /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getByText('单条真实成片')).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.getByText('批量真实成片')).toBeInTheDocument();
    expect(screen.queryByText('旧任务不展示')).not.toBeInTheDocument();
    expect(screen.queryByText('其他商品不展示')).not.toBeInTheDocument();
    expect(container.querySelectorAll('video[controls]')).toHaveLength(2);
    expect(screen.queryByTestId('content.push.adflow')).not.toBeInTheDocument();
    mocks.materials = [];
  });
  it('等待源素材关联完成后提交一次任务并把真实结果保存到当前来源', async () => {
    mocks.getSource.mockResolvedValue({ material: source, productId });
    mocks.create.mockResolvedValue({ id: 'analysis-task', status: 'queued' });
    mocks.get.mockResolvedValue({ id: 'analysis-task', status: 'succeeded', progress: 100 });
    mocks.versions.mockResolvedValue([{ parameters: { aiStructuredOutput: { hook: '按商品生成的建议' } } }]);
    const patched = vi.fn();
    function Harness() {
      const [state, setState] = useState({ ...defaultPersistedWorkflow, selectedProductIds: ['unrelated', 'doubao-baiying:123'], selectedVideoIds: [source.id] });
      return <SingleFissionRoute state={state} patch={(next) => { patched(next); setState((current) => ({ ...current, ...next })); }} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()} />;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[{ pathname: '/content-fission', state: { analyzeVideoId: source.id } }]}><Harness /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getByDisplayValue('按商品生成的建议')).toBeInTheDocument());
    expect(mocks.getSource).toHaveBeenCalledWith(source.id, ['unrelated', 'doubao-baiying:123']);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ productId, parameters: { sourceVideo: { id: source.id } } });
    expect(mocks.create.mock.calls[0][0].videoId).toBe(source.id);
    expect(patched).toHaveBeenLastCalledWith(expect.objectContaining({ fission: expect.objectContaining({
      sourceProductId: productId, sourceVideoId: source.id, analysisTaskId: 'analysis-task',
    }) }));
  });
});
