import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { defaultPersistedWorkflow } from '../../app/types';
import { originalFissionApi } from '../../services/fission-pipeline-api';

const sourceMaterial = { id: 'v1', productId: 'p1', title: '已采集源视频', creatorName: '测试达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0, sourceUrl: 'https://www.douyin.com/video/123', downloadStatus: 'link_only' };
const readySource = { ...sourceMaterial, id: '10000000-0000-0000-0000-000000000001', assetId: 'asset1', downloadStatus: 'ready', mediaValidated: true, reviewStatus: 'pending' as const };
const savedSpeech = { ...defaultPersistedWorkflow.fission, analysisTaskId: 'task-analysis', analysisByFrame: { '0': { scene: '产品特写', person: '', product: '', mood: '', hook: '', audience: '', direction: '', reason: '' } } };
const visualAnalysis = { scene: '已确认的桌面场景', person: '已确认的人物特征', product: '已确认的商品展示', mood: '已确认的情绪', hook: '已确认的文案钩子', audience: '已确认的人群', direction: '已确认的裂变方向', reason: '已确认的方向依据' };
const savedVisual = { ...defaultPersistedWorkflow.fission, analysisTaskId: 'task-visual', analysisByFrame: { '0': visualAnalysis } };
const visualVersion = { parameters: { aiStructuredOutput: visualAnalysis, analysisEvidence: { analysisBasis: 'video-frames', frames: [{ timestampSeconds: 0.1, url: 'https://storage.example/original-frame.jpg' }] } } };
const speechVersion = { parameters: { aiStructuredOutput: { creativeMethod: { hookPattern: '提问', pacing: '短快', demonstration: '特写', conversion: '查看规格', reusableTechniques: ['先问后展示'], avoidCopying: ['重设场景'] }, scene: '产品特写', shots: [{ sourceStartSeconds: 0, sourceEndSeconds: 3, sellingPoint: '可观察特征', visual: '产品特写' }] },
  analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, transcript: { model: 'whisper-fixture', segments: [{ start: 0, end: 3, text: '已识别原口播' }] } } } };

const versionMock = vi.fn();
const createMock = vi.fn();
const getMock = vi.fn();
const editMock = vi.fn();
const retryMock = vi.fn();
const transcriptMock = vi.hoisted(() => vi.fn());

vi.mock('../../services/fission-pipeline-api', async importOriginal => ({ ...await importOriginal<typeof import('../../services/fission-pipeline-api')>(), fissionPipelineApi: { transcript: transcriptMock, diagnostic: vi.fn(async () => ({ ready: false, message: '测试语音服务', models: [], voices: [] })), request: vi.fn(async () => ({
  configId: '', transcriptionModel: 'whisper-fixture', speechModel: 'tts-fixture', voice: 'alloy', connections: [], canEdit: true,
})) }, originalFissionApi: { request: vi.fn(async (path: string) => path.includes('video-config') ? { configId: 'fixture-connection', model: 'fixture-video', size: '720x1280', connections: [], canEdit: true } : path.includes('download-url') ? { url: 'https://media.example/product.png' } : { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['image1'], revision: 'confirmed-revision' }), uploadImage: vi.fn() } }));

vi.mock('../../services/api-client', () => ({
  apiMode: 'server' as const,
  apiClient: {
    generationTasks: {
      create: (...args: unknown[]) => createMock(...args),
      get: (...args: unknown[]) => getMock(...args),
      versions: (...args: unknown[]) => versionMock(...args),
      createVersion: (...args: unknown[]) => editMock(...args),
      retry: (...args: unknown[]) => retryMock(...args),
    },
    content: {
      generate: vi.fn(async () => []),
    },
  },
}));

const { ContentFissionPage } = await import('./ContentFissionPage');

function baseTask(overrides: Record<string, unknown>) {
  return { progress: 100, createdAt: '', updatedAt: '', ...overrides };
}

describe('ContentFissionPage 真实大模型链路', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('批次状态显示在各自模块顶部，进度改变不会只更新工作台顶部', async () => {
    const tasks = [
      {id:'visual-live',stage:'analysis',status:'running',progress:30,progressInfo:{kind:'units',stage:'已处理画面',completed:3,total:10}},
      {id:'audio-live',stage:'transcript',status:'queued',progress:0},
      {id:'board-live',stage:'storyboard',status:'queued',progress:0},
      {id:'video-one',stage:'generate',variant:1,status:'succeeded',progress:100},
      {id:'video-two',stage:'generate',variant:2,status:'running',progress:40},
    ];
    const props = {count:2,approved:false,productId:'p1',videoId:readySource.id,sourceMaterial:readySource,
      onCountChange:vi.fn(),onApprovedChange:vi.fn(),onNotify:vi.fn(),onPushToAdflow:vi.fn(),
      batchActions:{busy:true,tasks,analyze:vi.fn(),storyboard:vi.fn(),generate:vi.fn()}};
    let view!: ReturnType<typeof render>;
    await act(async () => { view=render(<ContentFissionPage {...props} />); });
    for(const [stage,title] of [['analysis','原视频关键帧分析'],['transcript','口播与镜头'],['storyboard','AI 分镜脚本'],['generate','裂变配置']]) {
      const header=screen.getByRole('heading',{name:title});
      const card=header.closest('.card')!;
      const status=within(card as HTMLElement).getByTestId('content.stage.'+stage);
      expect(status.parentElement).toHaveClass('card-body');
      expect(status.parentElement?.firstElementChild).toBe(status);
    }
    const analysisHeading=screen.getByRole('heading',{name:'原视频关键帧分析'});
    const transcriptHeading=screen.getByRole('heading',{name:'口播与镜头'});
    expect(Boolean(analysisHeading.compareDocumentPosition(transcriptHeading) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(screen.queryByTestId('content.analysis.status')).not.toBeInTheDocument();
    expect(screen.queryByText('待分析')).not.toBeInTheDocument();
    expect(screen.queryByText('待转写')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar',{name:'原视频画面分析进度'})).toHaveAttribute('aria-valuenow','30');
    expect(screen.getByRole('progressbar',{name:'裂变视频生成进度'})).toHaveAttribute('aria-valuenow','50');
    view.rerender(<ContentFissionPage {...props} batchActions={{...props.batchActions,tasks:tasks.map(t=>t.id==='visual-live'?{...t,progress:75,progressInfo:{kind:'units',stage:'已处理画面',completed:3,total:4}}:t)}} />);
    expect(screen.getByRole('progressbar',{name:'原视频画面分析进度'})).toHaveAttribute('aria-valuenow','75');
    expect(createMock).not.toHaveBeenCalled();
  });

  it.each(['prepare','storyboard','generate'] as const)('%s 提交阶段显示在对应模块，不能沿用上次已完成的进度',async pendingStage=>{
    const tasks=[{id:'old-board',stage:'storyboard',status:'succeeded',progress:100},{id:'old-generate',stage:'generate',status:'succeeded',progress:100}];
    await act(async()=>{render(<ContentFissionPage count={1} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()}
      batchActions={{busy:true,pendingStage,tasks,analyze:vi.fn(),storyboard:vi.fn(),generate:vi.fn()}} />);});
    const stages=pendingStage==='prepare'?['analysis','transcript']:[pendingStage];
    for(const stage of stages){
      const activity=screen.getByTestId('content.stage.'+stage);
      expect(activity).toHaveAttribute('data-state','submitting');
      expect(within(activity).getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
      expect(activity.querySelector('.loading-phone')).not.toBeNull();
    }
  });

  it.each([2, 7, 21])('增加至 %i 版后保留脚本一，提交补齐请求并展示所有版本', async count => {
    const first = { title: '保留的脚本一', logicSteps: [{ title: '原有逻辑', description: '从问题切入' }], productionTips: [{ category: '拍摄', title: '原有拍摄建议', detail: '窗边侧光' }], shots: [{ visual: '原有画面', durationSeconds: 5, analysis: '原有逐镜头分析', voiceover: '原有口播', subtitle: '重点字幕' }] };
    const second = { title: '新增的脚本二', shots: [{ visual: '全新画面', durationSeconds: 5 }] };
    const variants = [first, ...Array.from({ length: count - 1 }, (_, index) => ({ ...second, title: '新增脚本' + (index + 2) }))];
    const persist = vi.fn();
    const props = { approved: false, productId: 'p1', videoId: readySource.id, sourceMaterial: readySource,
      persistedFission: { ...savedSpeech, renderMode: 'ai-original' as const, storyboard: true, storyboardTaskId: 'script-one', storyboardOutput: first },
      onFissionChange: persist, onCountChange: vi.fn(), onApprovedChange: vi.fn(), onNotify: vi.fn(), onPushToAdflow: vi.fn() };
    versionMock.mockImplementation(async (id: string) => id === 'task-analysis' ? [speechVersion] : [{ parameters: { aiStructuredOutput: { ...first, variants } } }]);
    createMock.mockResolvedValue(baseTask({ id: 'script-two', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'script-two', status: 'succeeded' }));
    const view = render(<ContentFissionPage {...props} count={1} />);
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toBeInTheDocument());
    fireEvent.change(screen.getByRole('spinbutton', { name: '裂变数量' }), { target: { value: String(count) } });
    expect(props.onCountChange).toHaveBeenCalledWith(count);
    view.rerender(<ContentFissionPage {...props} count={count} />);
    expect(screen.getByRole('spinbutton', { name: '裂变数量' })).toHaveValue(count);
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent(first.title);
    expect(screen.getByTestId('content.storyboard.table')).toHaveTextContent('原有逐镜头分析');
    expect(screen.getByTestId('content.storyboard.table')).toHaveTextContent('重点字幕');
    expect(screen.getByText('原有拍摄建议')).toBeInTheDocument();
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('还差 ' + (count - 1) + ' 版');
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'storyboard', parameters: expect.objectContaining({ count, appendStoryboard: true, storyboardTaskId: 'script-one' }) })));
    await screen.findByRole('tab', { name: '脚本 ' + count });
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent(first.title);
    fireEvent.click(screen.getByRole('tab', { name: '脚本 ' + count }));
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent(variants[count - 1].title);
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('5s');
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ storyboardTaskId: 'script-two', storyboardOutput: { ...first, variants } }));
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('重新生成 ' + count + ' 版');
    view.unmount();
    await act(async () => { render(<ContentFissionPage {...props} count={count} persistedFission={persist.mock.calls.at(-1)![0]} />); });
    expect(screen.getByRole('tab', { name: '脚本 ' + count })).toBeInTheDocument();
    expect(screen.getByTestId('content.storyboard.table')).toHaveTextContent('原有逐镜头分析');
    expect(screen.getByText('原有拍摄建议')).toBeInTheDocument();
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('首次生成传递目标数量，补齐失败时不清除已有分镜', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'failed-script', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'failed-script', status: 'failed', errorMessage: '模型未返回可解析的原创分镜 JSON' }));
    versionMock.mockResolvedValue([speechVersion]);
    const props = { count: 2, approved: false, productId: 'p1', videoId: readySource.id, sourceMaterial: readySource,
      onCountChange: vi.fn(), onApprovedChange: vi.fn(), onNotify: vi.fn(), onPushToAdflow: vi.fn() };
    const view = render(<ContentFissionPage {...props} persistedFission={{ ...savedSpeech, renderMode: 'ai-original' }} />);
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ parameters: expect.objectContaining({ count: 2, appendStoryboard: false }) })));
    await screen.findByRole('alertdialog');
    view.unmount();
    await act(async () => { render(<ContentFissionPage {...props} persistedFission={{ ...savedSpeech, renderMode: 'ai-original', storyboard: true, storyboardTaskId: 'script-one', storyboardOutput: { title: '失败后仍保留的脚本', shots: [{ visual: '旧画面' }] } }} />); });
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('JSON'));
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('失败后仍保留的脚本');
  });

  it('镜头匹配 502 后保留口播和视觉分析，点击重试复用同一任务', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-audio-502', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-audio-502', status: 'failed', errorMessage: '口播转写已保存，后续镜头匹配模型调用失败。HTTP 502',
      providerResult: { metadata: { analysisStage: 'matching', analysisEvidence: speechVersion.parameters.analysisEvidence } } }));
    versionMock.mockImplementation(async (id: string) => id === 'task-visual' ? [visualVersion] : [speechVersion]);
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} persistedFission={savedVisual}
      onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toHaveTextContent('重试镜头匹配'));
    expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/original-frame.jpg');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('HTTP 502');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先完成口播转写与表现方法拆解');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    expect(transcriptMock).not.toHaveBeenCalled();
    retryMock.mockResolvedValue(baseTask({ id: 'task-audio-502', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-audio-502', status: 'succeeded' }));
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(retryMock).toHaveBeenCalledWith('task-audio-502'));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).not.toHaveTextContent('分析中'));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenLastCalledWith('task-audio-502');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
  });

  it('刷新恢复失败任务的口播检查点，不自动重试或清空已有画面分析', async () => {
    getMock.mockResolvedValue(baseTask({ id: 'task-saved-502', status: 'failed', errorMessage: 'HTTP 502',
      providerResult: { metadata: { analysisStage: 'matching', analysisEvidence: speechVersion.parameters.analysisEvidence } } }));
    versionMock.mockResolvedValue([visualVersion]);
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      persistedFission={{ ...savedVisual, transcriptTaskId: 'task-saved-502' }} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toHaveTextContent('重试镜头匹配'));
    expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(retryMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it('口播提交、进度和成功回填均保留视觉结果、关键帧和任务 ID，人工微调保存到视觉任务', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-audio', status: 'queued' }));
    let finish!: (value: ReturnType<typeof baseTask>) => void;
    getMock.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    versionMock.mockImplementation(async (id: string) => id === 'task-visual' ? [visualVersion] : [speechVersion]);
    const persist = vi.fn();
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} persistedFission={savedVisual}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/original-frame.jpg'));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(getMock).toHaveBeenCalledWith('task-audio'));
    expect(screen.getByTestId('content.audio.analyze')).toHaveTextContent('分析中');
    expect(screen.getByTestId('content.frame.analyze')).not.toHaveTextContent('分析中');
    expect(screen.getByTestId('content.analysis.status')).toHaveTextContent('已保存分析结果');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ analysisTaskId: 'task-visual', transcriptTaskId: 'task-audio', analysisByFrame: { '0': visualAnalysis } }));
    fireEvent.change(screen.getByTestId('content.analysis.edit'), { target: { value: '分析期间人工调整的钩子' } });
    finish(baseTask({ id: 'task-audio', status: 'succeeded' }));
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播'));
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(screen.getByTestId('content.analysis.person')).toHaveValue(visualAnalysis.person);
    expect(screen.getByTestId('content.analysis.product')).toHaveValue(visualAnalysis.product);
    expect(screen.getByTestId('content.analysis.mood')).toHaveValue(visualAnalysis.mood);
    expect(screen.getByTestId('content.analysis.direction')).toHaveValue(visualAnalysis.direction);
    expect(screen.getByTestId('content.analysis.edit')).toHaveValue('分析期间人工调整的钩子');
    expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/original-frame.jpg');
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ analysisTaskId: 'task-visual', transcriptTaskId: 'task-audio', analysisByFrame: { '0': { ...visualAnalysis, hook: '分析期间人工调整的钩子' } } }));
    fireEvent.click(screen.getByRole('button', { name: '保存微调' }));
    await waitFor(() => expect(editMock).toHaveBeenCalledWith('task-visual', expect.anything()));
  });

  it('口播失败的提示只在口播区显示，不覆盖视觉结果或视觉状态', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-audio-failed', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-audio-failed', status: 'failed', errorMessage: '语音网关不可用' }));
    versionMock.mockResolvedValue([visualVersion]);
    const persist = vi.fn();
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} persistedFission={savedVisual}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('语音网关不可用'));
    expect(screen.getByTestId('content.audio.status')).toHaveTextContent('分析失败');
    expect(screen.getByTestId('content.analysis.status')).toHaveTextContent('已保存分析结果');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/original-frame.jpg');
    expect(persist.mock.calls.every(([state]) => state.analysisTaskId === 'task-visual' && state.analysisByFrame['0'].scene === visualAnalysis.scene)).toBe(true);
  });

  it('口播读取进度失败后重试同一口播任务，不重新提交或启动视觉分析', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-audio-network', status: 'queued' }));
    getMock.mockRejectedValueOnce(new Error('口播进度网络异常')).mockResolvedValue(baseTask({ id: 'task-audio-network', status: 'succeeded' }));
    versionMock.mockImplementation(async (id: string) => id === 'task-visual' ? [visualVersion] : [speechVersion]);
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} persistedFission={savedVisual}
      onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toHaveTextContent('继续查看口播分析'));
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播'));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenLastCalledWith('task-audio-network');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(screen.getByTestId('content.analysis.status')).toHaveTextContent('已保存分析结果');
  });

  it('刷新后分别恢复视觉与口播任务，分镜与文字核查关联口播 ID', async () => {
    const review = { analysisVersionId: 'speech-version', revision: null, confirmed: false, reviewRequired: true, canEdit: true, duration: 3,
      transcript: speechVersion.parameters.analysisEvidence.transcript, asrTranscript: null, transcriptSource: 'asr' };
    transcriptMock.mockResolvedValue(review);
    getMock.mockResolvedValue(baseTask({ id: 'task-speech-saved', status: 'succeeded' }));
    versionMock.mockImplementation(async (id: string) => id === 'task-visual' ? [visualVersion] : [{ parameters: { ...speechVersion.parameters, analysisEvidence: { ...speechVersion.parameters.analysisEvidence, transcriptReviewRequired: true } } }]);
    const persist = vi.fn();
    render(<StrictMode><ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      persistedFission={{ ...savedVisual, transcriptTaskId: 'task-speech-saved', renderMode: 'ai-original', storyboard: true, storyboardTaskId: 'saved-script', storyboardOutput: { title: '保留的分镜', shots: [{ visual: '保留的镜头' }] } }}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(screen.getByTestId('content.transcript.review')).toHaveTextContent('已识别原口播'));
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenCalledWith('task-speech-saved');
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('保留的分镜');
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue(visualAnalysis.scene);
    expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/original-frame.jpg');
    transcriptMock.mockResolvedValue({ ...review, confirmed: true, revision: 'confirmed' });
    fireEvent.click(screen.getByRole('button', { name: '确认文字并保存' }));
    await waitFor(() => expect(transcriptMock).toHaveBeenLastCalledWith('task-speech-saved', expect.objectContaining({ analysisVersionId: 'speech-version' })));
    await waitFor(() => expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    createMock.mockRejectedValue(new Error('停止测试分镜提交'));
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ parameters: expect.objectContaining({ analysisTaskId: 'task-speech-saved', analysis: visualAnalysis }) })));
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ analysisTaskId: 'task-visual', transcriptTaskId: 'task-speech-saved' }));
  });

  it('口播成功后才失效依赖旧口播的分镜与成片，视觉结果不变', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-new-speech', status: 'queued' }));
    let finish!: (value: ReturnType<typeof baseTask>) => void;
    getMock.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    versionMock.mockImplementation(async (id: string) => id === 'task-visual' ? [visualVersion] : [speechVersion]);
    const persist = vi.fn();
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      persistedFission={{ ...savedVisual, renderMode: 'ai-original', storyboard: true, storyboardTaskId: 'old-script', storyboardOutput: { title: '旧版分镜', shots: [{ visual: '旧镜头' }] }, generatedVideoReady: true, productVideoTaskId: 'old-video', batchTaskId: 'old-batch', results: ['旧成片'] }}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(getMock).toHaveBeenCalledWith('task-new-speech'));
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('旧版分镜');
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ storyboard: true, productVideoTaskId: 'old-video', results: ['旧成片'] }));
    finish(baseTask({ id: 'task-new-speech', status: 'succeeded' }));
    await waitFor(() => expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播'));
    expect(screen.queryByTestId('content.storyboard.detail')).not.toBeInTheDocument();
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ analysisTaskId: 'task-visual', analysisByFrame: { '0': visualAnalysis }, transcriptTaskId: 'task-new-speech', storyboard: false, generatedVideoReady: false, storyboardOutput: undefined, productVideoTaskId: undefined, batchTaskId: undefined, results: [] }));
  });

  it('已入库视频请求真实抽帧，回填视觉字段并展示服务端关键帧', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-visual', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-visual', status: 'succeeded' }));
    versionMock.mockResolvedValue([{ parameters: {
      aiStructuredOutput: { scene: '红蓝画面', person: '未见人物', product: '未见商品', mood: '鲜明', hook: '创作建议' },
      analysisEvidence: { analysisBasis: 'video-frames', frames: [{ timestampSeconds: 0.1, url: 'https://storage.example/frame.jpg' }] },
    } }]);
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId="v1" sourceMaterial={{ ...sourceMaterial, assetId: 'asset1', downloadStatus: 'ready', mediaValidated: true }} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.frame.analyze'));
    await waitFor(() => expect(screen.getByTestId('content.analysis.scene')).toHaveValue('红蓝画面'));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ parameters: expect.objectContaining({ analysisBasis: 'video-frames' }) }));
    expect(screen.getByAltText('原视频关键帧 0.1 秒')).toHaveAttribute('src', 'https://storage.example/frame.jpg');
    expect(screen.getByTestId('content.analysis.status')).toHaveTextContent('未分析音频');
  });

  it.each([1, 3])('真实口播分析后直接按分镜生成 %i 条视频，不重复提交单条生成任务', async count => {
    createMock.mockResolvedValue(baseTask({ id: 'task-storyboard', type: 'storyboard', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-storyboard', type: 'storyboard', status: 'succeeded' }));
    versionMock.mockImplementation(async (id: string) => id === 'task-analysis' ? [speechVersion] : [{
      id: 'v2', taskId: 'task-storyboard', version: 2, inputAssetIds: [], outputAssetIds: [], createdAt: '',
      parameters: {
        aiStructuredOutput: {
          variants: Array.from({ length: count }, (_, index) => ({ title: `实测分镜 ${index + 1}`, publishCopy: '真实发布文案', shots: [{ visual: '商品特写', durationSeconds: 30 }] })),
          title: '实测分镜', creativeConcept: '书桌补水新场景', adaptationNotes: '借鉴节奏，重新设计画面与口播',
          durationSeconds: 30,
          shots: [{ index: 1, timeRange: '0-3s', visual: '产品特写', voiceover: '先看这里', durationSeconds: 4, videoPrompt: '书桌白色水杯，无字无声', factIds: [1], sellingPoint: '可观察特征' }],
          musicSuggestion: '轻快音乐',
          publishCopy: '真实发布文案',
        },
      },
    }]);

    const persist = vi.fn();
    const generate = vi.fn().mockResolvedValue([{ id: 'task-batch', title: '裂变任务', productId: 'p1', videoId: readySource.id, version: 1 }]);
    const refreshMaterials = vi.fn();
    await act(async () => { render(<ContentFissionPage count={count} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} generate={generate} onGeneratedMaterialsChange={refreshMaterials}
      persistedFission={savedSpeech}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />); });
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));

    await waitFor(() => expect(screen.getByTestId('content.storyboard.detail')).toBeInTheDocument());
    expect(screen.getByText(/实测分镜/)).toBeInTheDocument();
    expect(screen.getByText(/真实发布文案/)).toBeInTheDocument();
    expect(createMock.mock.calls[0][0].videoId).toBe(readySource.id);
    expect(createMock.mock.calls[0][0].parameters).toMatchObject({ count, renderMode: 'ai-original', analysisTaskId: 'task-analysis' });
    expect(createMock.mock.calls[0][0].parameters.sourceVideo.title).toBe(sourceMaterial.title);
    expect(screen.queryByTestId('content.video.generate')).not.toBeInTheDocument();
    expect(screen.getByTestId('content.transcript')).toHaveTextContent('已识别原口播');
    expect(screen.getByTestId('content.shot.matches')).toHaveTextContent('可观察特征');
    getMock.mockResolvedValue(baseTask({ id: 'task-batch', type: 'batch-fission', status: 'succeeded' }));
    await waitFor(() => expect(screen.getByTestId('content.fission.generate')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ batchTaskId: 'task-batch', productVideoTaskId: undefined, results: Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1} · 已完成`) })));
    expect(generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ count, storyboardTaskId: 'task-storyboard', analysisTaskId: 'task-analysis', renderMode: 'ai-original' }));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'storyboard' }));
    expect(refreshMaterials).toHaveBeenCalledOnce();
  });

  it.each([false, true])('恢复旧草稿时不依赖单条视频就绪状态 %s，保留历史结果并直接生成', async generatedVideoReady => {
    versionMock.mockResolvedValue([speechVersion]);
    getMock.mockResolvedValue(baseTask({ id: 'task-new-batch', type: 'batch-fission', status: 'succeeded' }));
    const generate = vi.fn().mockResolvedValue([{ id: 'task-new-batch', title: '新裂变任务', productId: 'p1', videoId: readySource.id, version: 1 }]);
    const persist = vi.fn();
    await act(async () => { render(<ContentFissionPage count={1} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      generate={generate} persistedFission={{ ...savedSpeech, renderMode: 'ai-original', storyboard: true, storyboardTaskId: 'saved-storyboard', storyboardOutput: { title: '已保存分镜', shots: [{ visual: '商品画面', durationSeconds: 5 }] }, generatedVideoReady, productVideoTaskId: 'legacy-video', results: ['历史成片'] }}
      onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />); });
    expect(screen.getByText('历史成片')).toBeInTheDocument();
    expect(screen.queryByTestId('content.video.generate')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ batchTaskId: 'task-new-batch', productVideoTaskId: 'legacy-video', results: ['裂变视频 1 · 已完成'] })));
    expect(generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ count: 1, storyboardTaskId: 'saved-storyboard' }));
    expect(createMock).not.toHaveBeenCalled();
  });

  it('口播按钮提交真实转写请求；语音失败时不能进入分镜或恢复旧文字海报状态', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-audio', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-audio', status: 'failed', errorMessage: '口播转写接口返回 HTTP 404' }));
    versionMock.mockResolvedValue([]);
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource}
      persistedFission={{ ...defaultPersistedWorkflow.fission, storyboard: true, generatedVideoReady: true }}
      onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先完成口播转写与表现方法拆解');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.audio.analyze'));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('HTTP 404'));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ parameters: expect.objectContaining({ transcribeAudio: true, analysisBasis: 'video-frames' }) }));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先完成口播转写与表现方法拆解');
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('content.transcript')).not.toBeInTheDocument();
  });

  it('回填素材信息建议，但不把模型猜测的画面当成识别结果', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-frame', type: 'frame-analysis', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-frame', type: 'frame-analysis', status: 'succeeded' }));
    versionMock.mockResolvedValue([{
      id: 'v1', taskId: 'task-frame', version: 1, inputAssetIds: [], outputAssetIds: [], createdAt: '',
      parameters: {
        aiStructuredOutput: {
          scene: 'AI 识别场景', person: 'AI 识别人物', product: 'AI 识别商品', mood: 'AI 识别情绪',
          hook: 'AI 钩子', audience: 'AI 人群', direction: 'AI 方向', reason: 'AI 理由',
        },
      },
    }]);

    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId="v1" sourceMaterial={sourceMaterial} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.frame.analyze'));

    await waitFor(() => expect(screen.getByDisplayValue('AI 钩子')).toBeInTheDocument());
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue('');
    expect(screen.queryByDisplayValue('AI 识别场景')).not.toBeInTheDocument();
  });

  it('空版本或非结构化输出时安全降级，不写入伪造内容', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-empty', type: 'storyboard', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-empty', type: 'storyboard', status: 'succeeded' }));
    versionMock.mockImplementation(async (id: string) => id === 'task-analysis' ? [speechVersion] : []);

    const notify = vi.fn();
    await act(async () => {
      render(<ContentFissionPage count={3} approved={false} productId="p1" videoId={readySource.id} sourceMaterial={readySource} persistedFission={savedSpeech} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={notify} onPushToAdflow={vi.fn()} />);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新确认商品资料' }));
    });
    await waitFor(() => expect(originalFissionApi.request).toHaveBeenCalledWith(
      'fission-pipeline/products/p1', 'PUT', expect.objectContaining({ name: '白色水杯' }),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: '重新确认商品资料' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));

    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('未返回结构化内容'));
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('未返回结构化内容'));
    expect(screen.queryByTestId('content.storyboard.detail')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先生成并确认原创分镜脚本');
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('确认后自动提交一次分析，StrictMode 不重复创建任务', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-auto', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-auto', status: 'succeeded' }));
    versionMock.mockResolvedValue([{ parameters: { aiStructuredOutput: { hook: '自动回填的钩子', direction: '商品演示建议' } } }]);
    const persist = vi.fn();
    render(<StrictMode><ContentFissionPage autoAnalyze count={3} approved={false} productId="p1" videoId="v1" sourceMaterial={sourceMaterial} onFissionChange={persist} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(screen.getByDisplayValue('自动回填的钩子')).toBeInTheDocument());
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p1', parameters: expect.objectContaining({ analysisBasis: 'metadata-only', sourceVideo: expect.objectContaining({ id: 'v1', title: sourceMaterial.title }) }) }));
    expect(createMock.mock.calls[0][0].videoId).toBe('v1');
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ sourceVideoId: 'v1', sourceProductId: 'p1', analysisTaskId: 'task-auto' }));
    expect(screen.queryByTestId('content.frame.switch')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看原视频' })).toHaveAttribute('href', sourceMaterial.sourceUrl);
  });

  it('源素材缺失时明确提示，不提交空输入任务', async () => {
    render(<ContentFissionPage autoAnalyze count={3} approved={false} videoId="v1" onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('所选源素材已不存在或无法读取');
    expect(screen.getByTestId('content.frame.analyze')).toBeDisabled();
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先选择已下载或上传、可读取的参考视频');
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('content.analysis.scene')).toHaveValue('');
    await waitFor(() => expect(screen.getByLabelText('转写模型')).toHaveValue('whisper-fixture'));
  });

  it('模型失败时在分析区展示具体原因', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-failed', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-failed', status: 'failed', errorMessage: '尚未配置可用的大模型' }));
    render(<ContentFissionPage autoAnalyze count={3} approved={false} videoId="v1" sourceMaterial={sourceMaterial} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('尚未配置可用的大模型'));
    expect(screen.getByTestId('content.analysis.status')).toHaveTextContent('分析失败');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('素材信息分析失败：');
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('生成失败');
    expect(screen.getByTestId('content.analysis.edit')).toHaveValue('');
  });

  it('返回页面后读取已有任务，不重新提交或覆盖已保存的结果', async () => {
    getMock.mockResolvedValue(baseTask({ id: 'task-existing', status: 'succeeded' }));
    versionMock.mockResolvedValue([{ parameters: { aiStructuredOutput: { hook: '恢复的钩子' } } }]);
    render(<ContentFissionPage count={3} approved={false} videoId="v1" sourceMaterial={sourceMaterial} persistedFission={{ ...defaultPersistedWorkflow.fission, sourceVideoId: 'v1', analysisTaskId: 'task-existing' }} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByDisplayValue('恢复的钩子')).toBeInTheDocument());
    expect(createMock).not.toHaveBeenCalled();
  });

  it('空分析输出不回填占位内容', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-empty', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-empty', status: 'succeeded' }));
    versionMock.mockResolvedValue([]);
    render(<ContentFissionPage autoAnalyze count={3} approved={false} videoId="v1" sourceMaterial={sourceMaterial} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('未返回可用的结构化内容'));
    expect(screen.getByTestId('content.analysis.edit')).toHaveValue('');
  });

  it('读取进度网络失败后继续查看已有任务，不重新创建', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-network', status: 'queued' }));
    getMock.mockRejectedValueOnce(new Error('网络暂时不可用')).mockResolvedValue(baseTask({ id: 'task-network', status: 'succeeded' }));
    versionMock.mockResolvedValue([{ parameters: { aiStructuredOutput: { hook: '恢复读取后的钩子' } } }]);
    render(<ContentFissionPage autoAnalyze count={3} approved={false} videoId="v1" sourceMaterial={sourceMaterial} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('网络暂时不可用'));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    fireEvent.click(screen.getByTestId('content.frame.analyze'));
    await waitFor(() => expect(screen.getByDisplayValue('恢复读取后的钩子')).toBeInTheDocument());
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenLastCalledWith('task-network');
  });

  it('空的人工保存草稿不阻止自动分析', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-blank', status: 'queued' }));
    getMock.mockResolvedValue(baseTask({ id: 'task-blank', status: 'succeeded' }));
    versionMock.mockResolvedValue([{ parameters: { aiStructuredOutput: { hook: '空草稿后的分析' } } }]);
    render(<ContentFissionPage autoAnalyze count={3} approved={false} videoId="v1" sourceMaterial={sourceMaterial} persistedFission={{ ...defaultPersistedWorkflow.fission, analysisByFrame: { '0': { scene: '', person: '', product: '', mood: '', hook: '', audience: '', direction: '', reason: '' } } }} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    await waitFor(() => expect(screen.getByDisplayValue('空草稿后的分析')).toBeInTheDocument());
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});
