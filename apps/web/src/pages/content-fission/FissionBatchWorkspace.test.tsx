import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FissionBatchWorkspace } from './FissionBatchWorkspace';
import { defaultPersistedWorkflow } from '../../app/types';
import { fissionBatchApi, type FissionBatch } from '../../services/fission-batch-api';
import { fallbackRecreationOptions } from './recreation-options';
import {billingRequest} from '../../services/billing-api';
vi.mock('../appeals/AppealEntry',()=>({AppealEntry:()=>null}));
vi.mock('../../services/billing-api',()=>({billingRequest:vi.fn(async()=>({clips:[]}))}));
const creativeRender=vi.hoisted(()=>vi.fn());

vi.mock('../../services/fission-batch-api',()=>{const api={create:vi.fn(),get:vi.fn(),save:vi.fn(),plan:vi.fn(),commit:vi.fn(),control:vi.fn(),confirmStoryboard:vi.fn()};return {fissionBatchApi:api,createFissionBatchClient:()=>api};});
vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({session:{id:'user',workspaceId:'workspace'}})}));
vi.mock('../../services/api-client',()=>({apiBaseUrl:'',apiMode:'server',apiClient:{videos:{getFissionSource:vi.fn(async(id:string)=>({material:{id,title:'Source '+id}}))}}}));
vi.mock('./FissionResults',()=>({FissionResults:({generatedMaterials}:any)=><>{generatedMaterials.map((material:any)=><span key={material.id}>{material.title}</span>)}</>}));
vi.mock('./FissionCreativeWorkspace',()=>({FissionCreativeWorkspace:(props:any)=>{const [saveResult,setSaveResult]=useState('');creativeRender(useLocation().pathname);return <section data-testid="batch-child" data-busy={props.busy}>
  <h3>{props.item.sourceVideoId}</h3><span>{props.item.draft.requiredFacts?.[0]??'No saved draft'}</span>
  <button onClick={()=>props.onDraftChange({requiredFacts:['Draft '+props.item.sourceVideoId]})}>编辑当前草稿</button>
  <button onClick={()=>props.onDirtyChange(true)}>商品资料未保存</button>
  <button onClick={props.onGenerate}>制作视频</button>
  <button onClick={props.onRetry}>重试脚本</button>
  <button disabled={props.busy} onClick={props.onConfirm}>{props.confirming?'审核确认中…':props.confirmationError?'重试确认分镜':'确认分镜'}</button>
  <output aria-label="分镜确认响应">{props.confirmationError|| (props.item.storyboardConfirmed?'已确认':'未确认')}</output>
  <button onClick={()=>{setSaveResult('等待保存响应');void props.onSaveStoryboard({title:'手动编辑的分镜',shots:[]}).then((result:any)=>setSaveResult(JSON.stringify(result))).catch((error:Error)=>setSaveResult(error.message));}}>保存测试分镜</button>
  <output aria-label="脚本保存响应">{saveResult}</output>
</section>;}}));

const makeBatch=():FissionBatch=>({id:'batch',status:'waiting',paused:false,stopped:false,planned:2,completed:0,items:[0,1].map(i=>({
  id:'item'+i,sourceVideoId:'video'+i,productId:'product'+i,position:i,count:1,revision:1,draft:{} as any,state:'pending',completed:0,readiness:'待准备',storyboardToken:null,storyboardConfirmed:false,
  source:{title:'素材标题'+i,creatorName:'达人',platform:'抖音',productName:'商品'+i,available:true},tasks:[],
}))});
let batch:FissionBatch;
function CurrentPath(){return <output aria-label="批次地址">{useLocation().pathname}</output>;}
function open(){const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}}),notify=vi.fn();return {...render(<MemoryRouter initialEntries={['/content-fission']}><QueryClientProvider client={client}><Routes><Route path="/content-fission" element={<FissionBatchWorkspace state={{...defaultPersistedWorkflow,selectedVideoIds:['video0','video1']}} notify={notify}/>}/><Route path="/content-fission/batches/:batchId" element={<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={notify}/>}/><Route path="/recreation/content-fission/batches/:batchId" element={<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={notify}/>}/></Routes></QueryClientProvider></MemoryRouter>),client,notify};}
function clickBatchAction(name:string){
  if(screen.getByRole('button',{name:'批量操作'}).getAttribute('aria-expanded')!=='true')fireEvent.click(screen.getByRole('button',{name:'批量操作'}));
  fireEvent.click(screen.getByRole('button',{name}));
}
describe('多素材裂变工作台',()=>{
  it('上游明确内容拒绝才能发起脚本修订，确认前不提交且不会制作视频',async()=>{
    batch.items[0].tasks=[{id:'failed-video',stage:'generate',variant:1,status:'failed',progress:0,
      contentRejection:{taskId:'failed-video',variant:1,reason:'效果承诺不符合要求',upstreamCode:'content_policy_violation'}}];
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'revision-plan',stage:'revise',total:0,durationSeconds:12,maxCredits:0,available:null,committed:false,
      specs:[{itemId:'item0',stage:'storyboard',variant:0}],skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValueOnce(batch);
    open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'根据拒绝原因重新生成脚本'}));
    const dialog=await screen.findByRole('dialog',{name:'确认按拒绝原因修订脚本'});
    expect(dialog).toHaveTextContent('不会自动提交视频生成');
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','revise',['item0'],expect.any(String));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','revision-plan'));
    expect(fissionBatchApi.plan).toHaveBeenCalledTimes(1);
  });
  it('普通技术失败不显示内容修订入口',async()=>{
    batch.items[0].tasks=[{id:'failed-video',stage:'generate',variant:1,status:'failed',progress:0,error:'content policy',errorCode:'VIDEO_SUBMISSION_UNCERTAIN'}];
    open();await screen.findByText('素材标题0');
    expect(screen.queryByRole('button',{name:'根据拒绝原因重新生成脚本'})).not.toBeInTheDocument();
  });
  it('保存资料使旧脚本过期时，重试改为核对最新资料创作计划，确认前不提交',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'stale',stage:'retry',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[],
      skipped:[{itemId:'item0',reason:'参考文件或商品资料已更新',recoveryStage:'create'}]})
      .mockResolvedValueOnce({operationId:'fresh',stage:'create',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,
        specs:[{itemId:'item0',stage:'storyboard',variant:0}],skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValueOnce(batch);
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'重试脚本'}));
    const dialog=await screen.findByRole('dialog',{name:'确认仿写脚本创作'});
    expect(dialog).toHaveTextContent('使用最新已保存资料重新创作脚本');
    expect(dialog).toHaveTextContent('不会自动制作视频');
    expect(fissionBatchApi.plan).toHaveBeenNthCalledWith(1,'batch','retry',['item0'],expect.any(String));
    expect(fissionBatchApi.plan).toHaveBeenNthCalledWith(2,'batch','create',['item0'],expect.any(String));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','fresh'));
  });
  it('普通失败或视频恢复不根据报错文字自动改为重新创作',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'blocked',stage:'retry',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[],
      skipped:[{itemId:'item0',reason:'参考文件或商品资料已更新，请重新生成仿写脚本'}]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'重试脚本'}));
    await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('参考文件或商品资料已更新'));
    expect(fissionBatchApi.plan).toHaveBeenCalledOnce();expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it.each(['product','recreation'] as const)('%s 新建批次在固定地址就绪前不挂载可编辑草稿',async kind=>{
    const prefix=kind==='recreation'?'/recreation/content-fission':'/content-fission';
    if(kind==='recreation')batch.recreationSessionId='recreation';
    let resolveGet!:(value:FissionBatch)=>void;
    const loaded=new Promise<FissionBatch>(resolve=>{resolveGet=resolve;});
    vi.mocked(fissionBatchApi.get).mockReturnValue(loaded);
    creativeRender.mockClear();
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const state={...defaultPersistedWorkflow,selectedVideoIds:['video0'],recreationSelectedVideoIds:['video0'],recreationSessionId:'recreation'};
    function Entry(){const {batchId}=useParams<{batchId:string}>();return <FissionBatchWorkspace key={batchId??'entry'} state={state} recreationMode={kind==='recreation'} notify={vi.fn()}/>;}
    const view=render(<MemoryRouter initialEntries={[prefix]}><QueryClientProvider client={client}><CurrentPath/><Routes><Route path={prefix} element={<Entry/>}/><Route path={prefix+'/batches/:batchId'} element={<Entry/>}/></Routes></QueryClientProvider></MemoryRouter>);
    await waitFor(()=>expect(screen.getByLabelText('批次地址')).toHaveTextContent(prefix+'/batches/batch'));
    expect(creativeRender).not.toHaveBeenCalled();
    expect(screen.queryByTestId('batch-child')).not.toBeInTheDocument();
    await act(async()=>resolveGet(structuredClone(batch)));
    await screen.findByTestId('batch-child');
    expect(creativeRender.mock.calls.every(([path])=>path===prefix+'/batches/batch')).toBe(true);
    expect(fissionBatchApi.create).toHaveBeenCalledTimes(1);
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    view.unmount();client.clear();
  });
  it('视频制作确认显示额外复核预算且未确认前不提交',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'quality-plan',stage:'generate',total:1,durationSeconds:5,maxCredits:0,available:null,committed:false,
      costBreakdown:{mode:'subscription',platformCharge:0,upstreamBilling:'enterprise-key',speechBilling:'model-native-no-tts',outputReview:{maxCalls:3,billing:'enterprise-key',priceStatus:'not-estimated',automaticVideoRegenerations:0}},
      specs:[{itemId:'item0',stage:'generate',variant:1}],skipped:[]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'制作视频'}));
    const dialog=await screen.findByRole('dialog',{name:'确认批量视频生成'});
    expect(dialog).toHaveTextContent('成片内容复核最多 3 次模型调用');
    expect(dialog).toHaveTextContent('金额以服务商账单为准');expect(dialog).toHaveTextContent('不自动付费重生成视频');
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('生成确认展示实际片段、模型和请求总秒数，不把未知报价显示为免费',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'clip-plan',stage:'generate',total:1,durationSeconds:15,maxCredits:0,available:null,committed:false,
      specs:[{itemId:'item0',stage:'generate',variant:0,body:{parameters:{videoGenerationPlan:{model:'seedance-2.0',requestCount:3,totalRequestedSeconds:15,quoteStatus:'not-requested',
        variants:[{variantIndex:1,targetDurationSeconds:15,clips:[{order:1,requestedDurationSeconds:5},{order:2,requestedDurationSeconds:5},{order:3,requestedDurationSeconds:5}]}]}}}}],skipped:[]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'制作视频'}));
    const dialog=await screen.findByRole('dialog',{name:'确认批量视频生成'});
    expect(dialog).toHaveTextContent('seedance-2.0 · 3 次生成 · 总请求时长 15 秒');
    expect(dialog).toHaveTextContent('5 + 5 + 5 秒');
    expect(dialog).toHaveTextContent('尚未取得网关报价');
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('成功片段直接展示，局部重试仅选择当前素材且先确认后提交',async()=>{
    batch.items[0].state='failed';
    batch.items[0].tasks=[{id:'partial-task',stage:'generate',variant:1,status:'failed',progress:12}];
    vi.mocked(billingRequest).mockResolvedValueOnce({clips:[{assetId:'saved',variant:1,shot:1,url:'/api/v1/assets/saved/content'}]});
    vi.mocked(fissionBatchApi.plan).mockResolvedValueOnce({operationId:'partial-retry',stage:'retry',total:1,durationSeconds:8,maxCredits:0,available:null,committed:false,specs:[{itemId:'item0',stage:'generate',variant:1,body:{parameters:{mediaTimingPolicyVersion:2,videoGenerationPlan:{model:'seedance-2.0',requestCount:1,totalRequestedSeconds:8,quoteStatus:'not-requested',variants:[]},recreationOptions:fallbackRecreationOptions}}}],skipped:[{itemId:'item1',reason:'无需恢复'}]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValueOnce(batch);
    open();await screen.findByRole('button',{name:'下载片段'});
    expect(screen.getByRole('tab',{name:'全部成片 (0)'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'重试失败部分'}));
    const dialog=await screen.findByRole('dialog',{name:'确认恢复失败任务'});
    expect(dialog).toHaveTextContent('是否继续恢复失败任务？');
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/媒体时长策略|seedance|网关报价|无需恢复/);
    expect(within(dialog).getByRole('button',{name:'取消'})).toBeEnabled();
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','retry',['item0'],expect.any(String));
    expect(dialog).not.toHaveTextContent('续跑将复用成功片段');
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','partial-retry'));
    expect(screen.getByRole('button',{name:'下载片段'})).toBeInTheDocument();
  });
  it.each(['/content-fission','/recreation/content-fission'])('离开 %s 页面不停止后台任务，返回和刷新读取同一任务结果',async prefix=>{
    if(prefix.startsWith('/recreation'))batch.recreationSessionId='recreation';
    batch.items[0].state='generating';
    batch.items[0].tasks=[{id:'durable-task',stage:'generate',variant:1,status:'running',progress:45}];
    const path=prefix+'/batches/batch';
    const mount=()=>{
      const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
      return {...render(<MemoryRouter initialEntries={[path]}><QueryClientProvider client={client}>
        <Link to="/elsewhere">离开工作台</Link><Link to={path}>返回工作台</Link>
        <Routes><Route path={prefix+'/batches/:batchId'} element={<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={vi.fn()}/>}/>
          <Route path="/elsewhere" element={<h1>其他页面</h1>}/></Routes>
      </QueryClientProvider></MemoryRouter>),client};
    };
    const first=mount();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('link',{name:'离开工作台'}));
    await screen.findByRole('heading',{name:'其他页面'});
    expect(fissionBatchApi.control).not.toHaveBeenCalled();
    batch.items[0].tasks[0]={...batch.items[0].tasks[0],status:'succeeded',progress:100};
    batch.items[0].outputs=[{id:'background-output',taskId:'durable-task',variant:1}];
    fireEvent.click(screen.getByRole('link',{name:'返回工作台'}));
    expect(await screen.findByText(/Source background-output/)).toBeInTheDocument();
    expect(screen.getByRole('region',{name:'任务进度'})).toHaveTextContent('已成功 1');
    first.unmount();first.client.clear();
    const refreshed=mount();
    expect(await screen.findByText(/Source background-output/)).toBeInTheDocument();
    expect(fissionBatchApi.get).toHaveBeenCalledWith('batch');
    expect(fissionBatchApi.create).not.toHaveBeenCalled();
    expect(fissionBatchApi.plan).not.toHaveBeenCalled();expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    expect(fissionBatchApi.control).not.toHaveBeenCalled();
    refreshed.unmount();refreshed.client.clear();
  });
  it('确认审核失败展示具体原因并解除锁定，重试成功后才提示已确认',async()=>{
    let reject!:(error:Error)=>void;
    vi.mocked(fissionBatchApi.confirmStoryboard).mockReturnValueOnce(new Promise((_resolve,fail)=>{reject=fail;}));
    const confirmed=makeBatch();confirmed.items[0].storyboardConfirmed=true;
    vi.mocked(fissionBatchApi.confirmStoryboard).mockResolvedValueOnce(confirmed);
    const {notify}=open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'审核确认中…'})).toBeDisabled());
    expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('未确认');
    expect(notify).not.toHaveBeenCalledWith('该条分镜已确认');
    fireEvent.click(screen.getByRole('button',{name:'审核确认中…'}));
    expect(fissionBatchApi.confirmStoryboard).toHaveBeenCalledTimes(1);
    await act(async()=>reject(new Error('成稿事实检查未通过：让寒气不再侵体缺少事实依据')));
    expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('让寒气不再侵体缺少事实依据');
    expect(screen.getByRole('button',{name:'重试确认分镜'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'重试确认分镜'}));
    await waitFor(()=>expect(notify).toHaveBeenCalledWith('该条分镜已确认'));
    expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('已确认');
    expect(screen.getByText('已保存 · 已确认')).toBeInTheDocument();
    expect(fissionBatchApi.plan).not.toHaveBeenCalled();expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('确认接口返回仍未确认时不能误报成功',async()=>{
    vi.mocked(fissionBatchApi.confirmStoryboard).mockResolvedValueOnce(makeBatch());
    const {notify}=open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));
    await waitFor(()=>expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('服务端尚未确认该分镜'));
    expect(notify).not.toHaveBeenCalledWith('该条分镜已确认');
    expect(screen.getByRole('button',{name:'重试确认分镜'})).toBeEnabled();
  });
  it('确认结果不会被更早开始的轮询覆盖为未确认',async()=>{
    let resolvePoll!:(value:FissionBatch)=>void,resolveConfirm!:(value:FissionBatch)=>void;
    const {client}=open();await screen.findByText('素材标题0');
    await waitFor(()=>expect(client.isFetching()).toBe(0));
    vi.mocked(fissionBatchApi.get).mockReturnValueOnce(new Promise(resolve=>{resolvePoll=resolve;}));
    const query=client.getQueryCache().getAll().find(q=>q.queryKey.at(-2)==='batch')!;
    let polling!:Promise<void>;
    act(()=>{polling=client.refetchQueries({queryKey:query.queryKey,exact:true});});
    await waitFor(()=>expect(resolvePoll).toBeTypeOf('function'));
    vi.mocked(fissionBatchApi.confirmStoryboard).mockReturnValueOnce(new Promise(resolve=>{resolveConfirm=resolve;}));
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));
    await waitFor(()=>expect(resolveConfirm).toBeTypeOf('function'));
    const confirmed=makeBatch();confirmed.items[0].storyboardConfirmed=true;
    await act(async()=>resolveConfirm(confirmed));
    await waitFor(()=>expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('已确认'));
    await act(async()=>{resolvePoll(makeBatch());await polling;});
    expect(screen.getByLabelText('分镜确认响应')).toHaveTextContent('已确认');
  });
  it('脚本保存等待配置落库后使用最新修订号，并返回服务端待调整原因',async()=>{
    let resolveScript!:(value:FissionBatch)=>void;
    const defaultSave=vi.mocked(fissionBatchApi.save).getMockImplementation()!;
    vi.mocked(fissionBatchApi.save).mockImplementationOnce(defaultSave).mockImplementationOnce(()=>new Promise(resolve=>{resolveScript=resolve;}));
    open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'编辑当前草稿'}));
    fireEvent.click(screen.getByRole('button',{name:'保存测试分镜'}));
    await waitFor(()=>expect(fissionBatchApi.save).toHaveBeenCalledTimes(2));
    expect(vi.mocked(fissionBatchApi.save).mock.calls[1][1].revision).toBe(2);
    expect(vi.mocked(fissionBatchApi.save).mock.calls[1][2]).toEqual({storyboard:true,storyboardOutput:{title:'手动编辑的分镜',shots:[]}});
    expect(screen.getByLabelText('脚本保存响应')).toHaveTextContent('等待保存响应');
    fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('脚本正在保存');
    const saved=structuredClone(batch);saved.items[0].revision++;saved.items[0].readiness='字幕过长';
    saved.items[0].storyboardValidation={constraints:[],issues:[]};
    await act(async()=>resolveScript(saved));
    expect(screen.getByLabelText('脚本保存响应')).toHaveTextContent('字幕过长');
    expect(screen.getByText('已保存 · 待调整')).toBeInTheDocument();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('脚本保存失败传回具体原因，切换和卸载不会偷偷重试失败脚本',async()=>{
    vi.mocked(fissionBatchApi.save).mockRejectedValueOnce(new Error('第 1 个镜头的内容格式不正确'));
    const view=open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'保存测试分镜'}));
    await waitFor(()=>expect(screen.getByLabelText('脚本保存响应')).toHaveTextContent('第 1 个镜头的内容格式不正确'));
    expect(screen.getByText('保存失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    await screen.findByRole('heading',{name:'video1'});
    view.unmount();await act(async()=>{});
    expect(fissionBatchApi.save).toHaveBeenCalledTimes(1);
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('普通商品的费用确认展示各素材真实设置，未确认不提交任务',async()=>{
    const options={...fallbackRecreationOptions,aspectRatio:'1:1' as const,resolution:'480p' as const,targetPlatform:'xiaohongshu' as const};
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'settings-op',stage:'generate',total:1,durationSeconds:5,maxCredits:10,available:100,committed:false,specs:[{itemId:'item0',stage:'generate',variant:1,body:{parameters:{recreationOptions:options}}}],skipped:[]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'制作视频'}));
    const dialog=await screen.findByRole('dialog',{name:'确认批量视频生成'});
    const summary=within(dialog).getByRole('list',{name:'本次计划的生成设置'});
    expect(summary).toHaveTextContent('1:1');expect(summary).toHaveTextContent('480p 导出');expect(summary).not.toHaveTextContent('小红书');
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('默认收起批量入口，无任务时不展示任务控制，关闭菜单不发起任务',async()=>{
    open();await screen.findByText('素材标题0');
    const trigger=screen.getByRole('button',{name:'批量操作'});
    expect(trigger).toHaveAttribute('aria-expanded','false');
    expect(screen.queryByRole('button',{name:'生成所选仿写脚本'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'确认批量生成'})).not.toBeInTheDocument();
    expect(screen.queryByRole('region',{name:'任务进度'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'制作视频'})).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole('group',{name:'所选素材批量操作'})).toHaveTextContent('已选 2 条素材');
    fireEvent.keyDown(document,{key:'Escape'});
    expect(trigger).toHaveFocus();expect(trigger).toHaveAttribute('aria-expanded','false');
    fireEvent.click(trigger);fireEvent.pointerDown(document.body);
    expect(trigger).toHaveAttribute('aria-expanded','false');
    fireEvent.click(screen.getByRole('checkbox',{name:'全选'}));fireEvent.click(trigger);
    expect(screen.getByRole('button',{name:'生成所选仿写脚本'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'确认批量生成'})).toBeDisabled();
    expect(fissionBatchApi.plan).not.toHaveBeenCalled();expect(fissionBatchApi.control).not.toHaveBeenCalled();
  });
  it('批量入口仅提交勾选素材，保留费用确认',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'selected-op',stage:'create',total:0,durationSeconds:5,maxCredits:10,available:100,committed:false,specs:[{itemId:'item1',stage:'storyboard',variant:0}],skipped:[]});
    open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('checkbox',{name:'选择素材1'}));clickBatchAction('生成所选仿写脚本');
    await screen.findByRole('dialog',{name:'确认仿写脚本创作'});
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','create',['item1'],expect.any(String));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('批量重试在任务进度内按失败状态和勾选范围显示',async()=>{
    batch.items[0].tasks=[{id:'failed',stage:'generate',variant:1,status:'failed',progress:0}];
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'retry-selected',stage:'retry',total:1,durationSeconds:5,maxCredits:0,available:100,committed:false,specs:[{itemId:'item0',stage:'generate',variant:1}],skipped:[]});
    open();await screen.findByText('素材标题0');
    const progress=screen.getByRole('region',{name:'任务进度'});
    expect(within(progress).queryByRole('button',{name:'暂停后续'})).not.toBeInTheDocument();
    expect(within(progress).queryByRole('button',{name:'停止后续'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox',{name:'选择素材1'}));
    expect(within(progress).getByRole('button',{name:'重试所选失败项'})).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox',{name:'选择素材1'}));fireEvent.click(screen.getByRole('checkbox',{name:'选择素材2'}));
    fireEvent.click(within(progress).getByRole('button',{name:'重试所选失败项'}));
    await screen.findByRole('dialog',{name:'确认恢复失败任务'});
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','retry',['item0'],expect.any(String));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('暂停批次即使已无执行任务仍可恢复，停止需确认且不再显示恢复入口',async()=>{
    batch.paused=true;
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    open();await screen.findByText('素材标题0');
    const progress=screen.getByRole('region',{name:'任务进度'});
    expect(within(progress).getByRole('button',{name:'恢复派发'})).toBeEnabled();
    fireEvent.click(within(progress).getByRole('button',{name:'停止后续'}));expect(fissionBatchApi.control).not.toHaveBeenCalled();
    fireEvent.click(within(progress).getByRole('button',{name:'停止后续'}));
    await waitFor(()=>expect(progress).toHaveTextContent('批次已停止派发'));
    expect(fissionBatchApi.control).toHaveBeenCalledWith('batch','stop',undefined);
    expect(within(progress).queryByRole('button')).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledTimes(2);confirm.mockRestore();
  });
  it('全部任务成功后不再展示暂停停止或重试',async()=>{
    batch.items[0].tasks=[{id:'done',stage:'generate',variant:1,status:'succeeded',progress:100}];
    open();await screen.findByText('素材标题0');
    expect(screen.getByRole('region',{name:'任务进度'})).toHaveTextContent('已成功 1');
    expect(within(screen.getByRole('region',{name:'任务进度'})).queryByRole('button')).not.toBeInTheDocument();
  });
  it('重登后按固定链接读取原批次和旧成片，不会重新创建任务',async()=>{
    const historical=makeBatch();
    historical.title='历史创作';historical.recreationSessionId='recreation';
    historical.items[0].outputs=[{id:'prior-output',taskId:'prior-success',variant:1}];
    historical.items[0].tasks=[{id:'latest-failure',stage:'generate',variant:1,status:'failed',progress:10}];
    vi.mocked(fissionBatchApi.get).mockResolvedValue(historical);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const workspace=<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={vi.fn()}/>;
    render(<MemoryRouter initialEntries={['/content-fission/batches/batch']}><QueryClientProvider client={client}><CurrentPath/><Routes><Route path="/content-fission/batches/:batchId" element={workspace}/><Route path="/recreation/content-fission/batches/:batchId" element={workspace}/></Routes></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByRole('heading',{name:'历史创作'})).toBeInTheDocument();
    expect(await screen.findByText(/Source prior-output/)).toBeInTheDocument();
    await waitFor(()=>expect(screen.getByLabelText('批次地址')).toHaveTextContent('/recreation/content-fission/batches/batch'));
    expect(fissionBatchApi.get).toHaveBeenCalledWith('batch');
    expect(fissionBatchApi.create).not.toHaveBeenCalled();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('普通历史批次不受残留复刻会话影响，并纠正错误的复刻地址',async()=>{
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const workspace=<FissionBatchWorkspace state={{...defaultPersistedWorkflow,flowMode:'recreation',recreationSessionId:'stale-session'}} notify={vi.fn()}/>;
    render(<MemoryRouter initialEntries={['/recreation/content-fission/batches/batch']}><QueryClientProvider client={client}><CurrentPath/><Routes><Route path="/content-fission/batches/:batchId" element={workspace}/><Route path="/recreation/content-fission/batches/:batchId" element={workspace}/></Routes></QueryClientProvider></MemoryRouter>);
    await screen.findByRole('heading',{name:'video0'});
    await waitFor(()=>expect(screen.getByLabelText('批次地址')).toHaveTextContent('/content-fission/batches/batch'));
    expect(fissionBatchApi.create).not.toHaveBeenCalled();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('混合计划逐条展示报价冻结参数，不使用当前草稿或全局设置冒充',async()=>{
    batch.recreationSessionId='recreation';
    const selected={version:1 as const,durationSeconds:15,aspectRatio:'1:1' as const,resolution:'1080p' as const,targetPlatform:'tiktok' as const,language:'en-US' as const,voiceover:false,soundEffects:true,preserveBrand:false,transitionMode:'cut' as const};
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'settings-op',stage:'generate',total:2,durationSeconds:5,size:'720x1280',maxCredits:200,available:300,committed:false,specs:[
      {itemId:'item0',stage:'generate',variant:1,body:{parameters:{recreationOptions:selected,durationSeconds:15,size:'720x1280'}}},
      {itemId:'item1',stage:'generate',variant:1,body:{parameters:{durationSeconds:10,size:'1280x720'}}},
    ],skipped:[]});
    open();await screen.findByText('素材标题0');clickBatchAction('确认批量生成');
    const dialog=await screen.findByRole('dialog'),settings=within(dialog).getByRole('list',{name:'本次计划的生成设置'});
    expect(within(settings).getAllByRole('listitem')).toHaveLength(2);
    expect(settings).toHaveTextContent('15 秒');expect(settings).toHaveTextContent('1:1');expect(settings).toHaveTextContent('1080p');
    expect(settings).toHaveTextContent('素材 2：10 秒 · 横屏 16:9');
    expect(within(dialog).queryByText('每条时长')).not.toBeInTheDocument();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it.each(['create','generate'] as const)('%s 核对与确认提交期间显示真实等待进度', async stage=>{
    let resolvePlan!:(value:any)=>void,resolveCommit!:(value:FissionBatch)=>void;
    vi.mocked(fissionBatchApi.plan).mockReturnValue(new Promise(resolve=>{resolvePlan=resolve;}));
    vi.mocked(fissionBatchApi.commit).mockReturnValue(new Promise(resolve=>{resolveCommit=resolve;}));
    open();await screen.findByText('素材标题0');
    const button=stage==='create'?'生成所选仿写脚本':'确认批量生成';
    clickBatchAction(button);
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(document.querySelector('.loading-phone')).not.toBeNull();
    expect(screen.getByTestId('batch-child')).toHaveAttribute('data-busy','true');
    await act(async()=>resolvePlan({operationId:'pending-operation',stage,total:1,durationSeconds:5,maxCredits:0,available:null,committed:false,
      specs:[{itemId:'item0',stage,variant:1}],skipped:[]}));
    const dialog=screen.getByRole('dialog');
    for(const text of ['本次素材','阶段任务','平台任务费','上游模型费用','内部语音'])expect(within(dialog).queryByText(text)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/本次确认仅创建参考视频分析/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledTimes(1));
    expect(within(dialog).getByRole('progressbar',{name:'正在提交并启动批次任务进度'})).not.toHaveAttribute('aria-valuenow');
    expect(within(dialog).getByRole('button',{name:'取消'})).toBeDisabled();
    await act(async()=>resolveCommit(makeBatch()));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('批次提交失败后清除加载并允许重试，不伪装完成',async()=>{
    let rejectPlan!:(reason:Error)=>void;
    vi.mocked(fissionBatchApi.plan).mockReturnValue(new Promise((_resolve,reject)=>{rejectPlan=reject;}));
    open();await screen.findByText('素材标题0');
    clickBatchAction('生成所选仿写脚本');
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalled());
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    await act(async()=>rejectPlan(new Error('服务暂不可用')));
    expect(screen.getByRole('alert')).toHaveTextContent('服务暂不可用');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'生成所选仿写脚本'})).toBeEnabled();
  });

  beforeEach(()=>{
    vi.clearAllMocks();batch=makeBatch();
    vi.mocked(fissionBatchApi.create).mockImplementation(async()=>structuredClone(batch));
    vi.mocked(fissionBatchApi.get).mockImplementation(async()=>structuredClone(batch));
    vi.mocked(fissionBatchApi.save).mockImplementation(async(_id,item,draft,count)=>{
      const i=batch.items.find(i=>i.id===item.id)!;i.draft={...i.draft,...draft} as any;i.count=count??i.count;i.revision++;
      batch.planned=batch.items.reduce((n,i)=>n+i.count,0);return structuredClone(batch);
    });
    vi.mocked(fissionBatchApi.control).mockImplementation(async(_id,action)=>{batch.paused=action==='pause';batch.stopped=action==='stop'||batch.stopped;return structuredClone(batch);});
  });
  it('保留两条参考素材并默认各一版，不会只展示第一条',async()=>{
    open();expect(await screen.findByText('素材标题0')).toBeInTheDocument();expect(screen.getByText('素材标题1')).toBeInTheDocument();
    expect(screen.getAllByText('0/1 版')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('heading',{name:'video1'})).toBeInTheDocument();
  });
  it('有质量诊断数据时也不展示解析与交付质量区块，保留执行历史',async()=>{
    batch.items[0].tasks=[{id:'reference',stage:'transcript',variant:0,status:'succeeded',progress:100,
      referenceQuality:{policyVersion:1,status:'warning',issues:['REFERENCE_AUDIO_INCOMPLETE'],generationAllowed:true}}];
    open();await screen.findByText('素材标题0');
    expect(screen.queryByRole('region',{name:'解析与交付质量'})).not.toBeInTheDocument();
    expect(screen.queryByText('解析与交付质量')).not.toBeInTheDocument();
    expect(screen.queryByText('参考完整度')).not.toBeInTheDocument();
    expect(screen.getByText('全部执行记录与重试历史')).toBeInTheDocument();
  });
  it('重新开始需要确认，失败重试使用同一幂等键并打开新创作',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    open();await screen.findByText('素材标题0');
    const button=screen.getByRole('button',{name:'重新开始'});
    fireEvent.click(button);expect(fissionBatchApi.create).toHaveBeenCalledTimes(1);
    vi.mocked(fissionBatchApi.create).mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce({...makeBatch(),id:'new-batch'});
    fireEvent.click(button);expect(await screen.findByRole('alert')).toHaveTextContent('连接中断');
    const key=vi.mocked(fissionBatchApi.create).mock.calls[1][1];
    fireEvent.click(button);
    await waitFor(()=>expect(fissionBatchApi.create).toHaveBeenCalledTimes(3));
    expect(fissionBatchApi.create).toHaveBeenLastCalledWith(['video0','video1'],key,undefined);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('旧任务和成果会保留'));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('重新开始前阻止丢失未保存的商品资料',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'商品资料未保存'}));fireEvent.click(screen.getByRole('button',{name:'重新开始'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('未保存修改');expect(fissionBatchApi.create).toHaveBeenCalledTimes(1);
  });
  it('重新开始切换到新创作并重置旧素材的选择',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);
    batch.recreationSessionId='recreation';batch.items[0].draft={requiredFacts:['旧草稿']} as any;
    const fresh=makeBatch();fresh.id='new-batch';fresh.recreationSessionId='recreation';fresh.title='新创作';
    fresh.items=fresh.items.map(i=>({...i,id:'new-'+i.id}));
    vi.mocked(fissionBatchApi.get).mockImplementation(async id=>structuredClone(id==='new-batch'?fresh:batch));
    vi.mocked(fissionBatchApi.create).mockResolvedValue(fresh);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const workspace=<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={vi.fn()}/>;
    render(<MemoryRouter initialEntries={['/content-fission/batches/batch']}><QueryClientProvider client={client}><CurrentPath/><Routes><Route path="/content-fission/batches/:batchId" element={workspace}/><Route path="/recreation/content-fission/batches/:batchId" element={workspace}/></Routes></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByText('旧草稿')).toBeInTheDocument();
    await waitFor(()=>expect(screen.getByLabelText('批次地址')).toHaveTextContent('/recreation/content-fission/batches/batch'));
    fireEvent.click(screen.getByRole('checkbox',{name:'选择素材1'}));
    fireEvent.click(screen.getByRole('button',{name:'重新开始'}));
    expect(await screen.findByRole('heading',{name:'新创作'})).toBeInTheDocument();
    expect(screen.getByRole('checkbox',{name:'选择素材1'})).toBeChecked();
    expect(screen.getByRole('checkbox',{name:'选择素材2'})).toBeChecked();
    expect(screen.getByText('No saved draft')).toBeInTheDocument();
    expect(fissionBatchApi.create).toHaveBeenCalledWith(['video0','video1'],expect.any(String),'recreation');
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('切换前保存当前草稿，切回时不会串用另一条内容',async()=>{
    open();await screen.findByRole('heading',{name:'video0'});
    fireEvent.click(screen.getByRole('button',{name:'编辑当前草稿'}));fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('heading',{name:'video1'})).toBeInTheDocument();
    expect(fissionBatchApi.save).toHaveBeenCalledWith('batch',expect.objectContaining({id:'item0'}),{requiredFacts:['Draft video0']});
    fireEvent.click(screen.getByRole('button',{name:'上一条素材'}));expect(await screen.findByText('Draft video0')).toBeInTheDocument();
  });
  it('未保存商品资料时阻止切换，避免丢失用户修改',async()=>{
    open();await screen.findByRole('heading',{name:'video0'});
    fireEvent.click(screen.getByRole('button',{name:'商品资料未保存'}));fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('未保存修改');expect(screen.getByRole('heading',{name:'video0'})).toBeInTheDocument();
  });
  it('批量计划明确总数和跳过原因，只有确认才提交',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'operation',stage:'generate',total:3,durationSeconds:5,maxCredits:150,available:300,committed:false,
      specs:[{itemId:'item0',stage:'generate',variant:1},{itemId:'item1',stage:'generate',variant:1},{itemId:'item1',stage:'generate',variant:2}],skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValue(makeBatch());
    open();await screen.findByText('素材标题0');clickBatchAction('确认批量生成');
    const dialog=await screen.findByRole('dialog');expect(within(dialog).queryByText('成片总数')).not.toBeInTheDocument();expect(within(dialog).getByRole('button',{name:'确认并开始'})).toBeEnabled();
    expect(within(dialog).getByText('素材 2：2 版')).toBeInTheDocument();expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','operation'));
  });
  it.each(['create','generate'] as const)('%s 费用确认展示报价快照策略，失效错误保留在弹窗内',async stage=>{
    batch.recreationSessionId='recreation';
    batch.items[0].count=2;
    batch.items[0].draft.recreationPolicy={version:1,variants:['structure','expression']};
    const policy={version:1 as const,variants:['scene','opening'] as const};
    const specs=stage==='create'
      ? [{itemId:'item0',stage:'storyboard',variant:0,body:{parameters:{recreationPolicy:{...policy,variants:[...policy.variants]}}}}]
      : [1,2].map(variant=>({itemId:'item0',stage:'generate',variant,body:{parameters:{recreationPolicy:{...policy,variants:[...policy.variants]}}}}));
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'policy-op',stage,total:2,durationSeconds:5,maxCredits:100,available:300,committed:false,specs,skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockRejectedValue(new Error('计划已变化，请重新核对费用'));
    open();await screen.findByText('素材标题0');
    clickBatchAction(stage==='create'?'生成所选仿写脚本':'确认批量生成');
    const dialog=await screen.findByRole('dialog');
    const strategies=within(dialog).getByRole('list',{name:'本次计划的版本策略'});
    expect(within(strategies).getAllByRole('listitem')).toHaveLength(2);
    expect(strategies).toHaveTextContent('第 1 版：场景变化');
    expect(strategies).toHaveTextContent('第 2 版：开头变化');
    expect(strategies).not.toHaveTextContent('表达变化');
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('计划已变化，请重新核对费用');
    expect(within(dialog).getByRole('button',{name:'取消'})).toBeEnabled();
    expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','policy-op');
  });
  it('暂停后禁用新的批量提交，恢复可继续派发',async()=>{
    batch.items[0].tasks=[{id:'queued',stage:'generate',variant:1,status:'queued',progress:0}];
    open();await screen.findByText('素材标题0');
    fireEvent.click(within(screen.getByRole('region',{name:'任务进度'})).getByRole('button',{name:'暂停后续'}));
    expect(await screen.findByRole('button',{name:'恢复派发'})).toBeInTheDocument();
    clickBatchAction('确认批量生成');
    expect(screen.getByRole('button',{name:'确认批量生成'})).toBeDisabled();
    expect(fissionBatchApi.plan).not.toHaveBeenCalled();
    expect(fissionBatchApi.control).toHaveBeenCalledWith('batch','pause',undefined);
    fireEvent.click(screen.getByRole('button',{name:'恢复派发'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'暂停后续'})).toBeInTheDocument());
    expect(fissionBatchApi.control).toHaveBeenLastCalledWith('batch','resume',undefined);
  });
  it('未就绪条目逐条说明原因，不静默只生成第一条',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'blocked-plan',stage:'generate',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[],
      skipped:[{itemId:'item0',reason:'请先确认口播'},{itemId:'item1',reason:'请先确认商品资料'}]});
    open();await screen.findByText('素材标题0');clickBatchAction('确认批量生成');
    const alert=await screen.findByRole('alert');expect(alert).toHaveTextContent('素材 1：请先确认口播');
    expect(alert).toHaveTextContent('素材 2：请先确认商品资料');expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('已有成片任务失败时从再次生成进入恢复确认，不重复创建成片',async()=>{
    for(const item of batch.items)item.tasks=[{id:'failed-'+item.id,stage:'generate',variant:1,status:'failed',progress:0}];
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'retry-op',stage:'retry',total:2,durationSeconds:5,maxCredits:0,available:null,committed:false,
      specs:batch.items.map(i=>({itemId:i.id,stage:'generate',variant:1})),skipped:[]});
    open();await screen.findByText('素材标题0');clickBatchAction('确认批量生成');
    await screen.findByRole('dialog',{name:'确认恢复失败任务'});
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','retry',['item0','item1'],expect.any(String));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('新分镜确认后保留历史成片，但制作视频创建新任务',async()=>{
    batch.items[0].storyboardConfirmed=true;
    batch.items[0].outputs=[{id:'old-output',taskId:'old-task',variant:1}];
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'new-op',stage:'generate',total:1,durationSeconds:5,maxCredits:50,available:300,committed:false,
      specs:[{itemId:'item0',stage:'generate',variant:1}],skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValue(batch);
    open();await screen.findByRole('heading',{name:'video0'});
    fireEvent.click(screen.getByRole('button',{name:'制作视频'}));
    const dialog=await screen.findByRole('dialog');
    expect(fissionBatchApi.plan).toHaveBeenCalledWith('batch','generate',['item0'],expect.any(String));
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));
    await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','new-op'));
    expect(await screen.findByText(/Source old-output/)).toBeInTheDocument();
  });
});
