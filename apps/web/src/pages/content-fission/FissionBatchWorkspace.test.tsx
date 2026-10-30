import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FissionBatchWorkspace } from './FissionBatchWorkspace';
import { defaultPersistedWorkflow } from '../../app/types';
import { fissionBatchApi, type FissionBatch } from '../../services/fission-batch-api';

vi.mock('../../services/fission-batch-api',()=>({fissionBatchApi:{restore:vi.fn(),get:vi.fn(),save:vi.fn(),plan:vi.fn(),commit:vi.fn(),control:vi.fn(),confirmStoryboard:vi.fn()}}));
vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({session:{id:'user',workspaceId:'workspace'}})}));
vi.mock('../../services/api-client',()=>({apiBaseUrl:'',apiMode:'server',apiClient:{videos:{getFissionSource:vi.fn(async(id:string)=>({material:{id,title:'Source '+id}}))}}}));
vi.mock('../../services/data/query-hooks',()=>({useVideoMaterialsQuery:()=>({data:[]})}));
vi.mock('./FissionResults',()=>({FissionResults:()=>null}));
vi.mock('./ContentFissionPage',()=>({ContentFissionPage:(props:any)=><section data-testid="batch-child" data-pending-stage={props.batchActions.pendingStage}>
  <h3>{props.videoId}</h3><span>{props.persistedFission.analysisByFrame?.['0']?.hook??'No saved draft'}</span>
  <button onClick={()=>props.onDraftChange({analysisByFrame:{'0':{hook:'Draft '+props.videoId}}})}>编辑当前草稿</button>
  <button onClick={()=>props.onUnsavedChange(true)}>口播未保存</button>
  <button onClick={()=>props.onUnsavedChange(false)}>保存口播</button>
</section>}));

const makeBatch=():FissionBatch=>({id:'batch',status:'waiting',paused:false,stopped:false,planned:2,completed:0,items:[0,1].map(i=>({
  id:'item'+i,sourceVideoId:'video'+i,productId:'product'+i,position:i,count:1,revision:1,draft:{} as any,state:'pending',completed:0,readiness:'待准备',storyboardToken:null,storyboardConfirmed:false,
  source:{title:'素材标题'+i,creatorName:'达人',platform:'抖音',productName:'商品'+i,available:true},tasks:[],
}))});
let batch:FissionBatch;
function open(){const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});return render(<MemoryRouter><QueryClientProvider client={client}><FissionBatchWorkspace state={{...defaultPersistedWorkflow,selectedVideoIds:['video0','video1']}} notify={vi.fn()}/></QueryClientProvider></MemoryRouter>);}
describe('多素材裂变工作台',()=>{
  it.each(['prepare','storyboard','generate'] as const)('%s 核对与确认提交期间显示真实等待进度', async stage=>{
    let resolvePlan!:(value:any)=>void,resolveCommit!:(value:FissionBatch)=>void;
    vi.mocked(fissionBatchApi.plan).mockReturnValue(new Promise(resolve=>{resolvePlan=resolve;}));
    vi.mocked(fissionBatchApi.commit).mockReturnValue(new Promise(resolve=>{resolveCommit=resolve;}));
    open();await screen.findByText('素材标题0');
    const button=stage==='prepare'?'批量分析':stage==='storyboard'?'生成所选分镜':'确认批量生成';
    fireEvent.click(screen.getByRole('button',{name:button}));
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(document.querySelector('.loading-phone')).not.toBeNull();
    expect(screen.getByTestId('batch-child')).toHaveAttribute('data-pending-stage',stage);
    await act(async()=>resolvePlan({operationId:'pending-operation',stage,total:1,durationSeconds:5,maxCredits:0,available:null,committed:false,
      specs:[{itemId:'item0',stage,variant:1}],skipped:[]}));
    const dialog=screen.getByRole('dialog');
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
    fireEvent.click(screen.getByRole('button',{name:'批量分析'}));
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalled());
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    await act(async()=>rejectPlan(new Error('服务暂不可用')));
    expect(screen.getByRole('alert')).toHaveTextContent('服务暂不可用');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'批量分析'})).toBeEnabled();
  });

  beforeEach(()=>{
    vi.clearAllMocks();batch=makeBatch();
    vi.mocked(fissionBatchApi.restore).mockImplementation(async()=>structuredClone(batch));
    vi.mocked(fissionBatchApi.get).mockImplementation(async()=>structuredClone(batch));
    vi.mocked(fissionBatchApi.save).mockImplementation(async(_id,item,draft,count)=>{
      const i=batch.items.find(i=>i.id===item.id)!;i.draft={...i.draft,...draft} as any;i.count=count??i.count;i.revision++;
      batch.planned=batch.items.reduce((n,i)=>n+i.count,0);return structuredClone(batch);
    });
    vi.mocked(fissionBatchApi.control).mockImplementation(async(_id,action)=>{batch.paused=action==='pause';return structuredClone(batch);});
  });
  it('保留两条参考素材并默认各一版，不会只展示第一条',async()=>{
    open();expect(await screen.findByText('素材标题0')).toBeInTheDocument();expect(screen.getByText('素材标题1')).toBeInTheDocument();
    expect(screen.getAllByText('0/1 版')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('heading',{name:'video1'})).toBeInTheDocument();
  });
  it('切换前保存当前草稿，切回时不会串用另一条内容',async()=>{
    open();await screen.findByRole('heading',{name:'video0'});
    fireEvent.click(screen.getByRole('button',{name:'编辑当前草稿'}));fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('heading',{name:'video1'})).toBeInTheDocument();
    expect(fissionBatchApi.save).toHaveBeenCalledWith('batch',expect.objectContaining({id:'item0'}),{analysisByFrame:{'0':{hook:'Draft video0'}}});
    fireEvent.click(screen.getByRole('button',{name:'上一条素材'}));expect(await screen.findByText('Draft video0')).toBeInTheDocument();
  });
  it('未保存口播时阻止切换，避免丢失用户修改',async()=>{
    open();await screen.findByRole('heading',{name:'video0'});
    fireEvent.click(screen.getByRole('button',{name:'口播未保存'}));fireEvent.click(screen.getByRole('button',{name:'下一条素材'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('未保存修改');expect(screen.getByRole('heading',{name:'video0'})).toBeInTheDocument();
  });
  it('批量计划明确总数和跳过原因，只有确认才提交',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'operation',stage:'generate',total:3,durationSeconds:5,maxCredits:150,available:300,committed:false,
      specs:[{itemId:'item0',stage:'generate',variant:1},{itemId:'item1',stage:'generate',variant:1},{itemId:'item1',stage:'generate',variant:2}],skipped:[]});
    vi.mocked(fissionBatchApi.commit).mockResolvedValue(makeBatch());
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'确认批量生成'}));
    const dialog=await screen.findByRole('dialog');expect(within(dialog).getByText('成片总数')).toBeInTheDocument();expect(within(dialog).getByText('3')).toBeInTheDocument();
    expect(within(dialog).getByText('素材 2：2 版')).toBeInTheDocument();expect(fissionBatchApi.commit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'确认并开始'}));await waitFor(()=>expect(fissionBatchApi.commit).toHaveBeenCalledWith('batch','operation'));
  });
  it('暂停后禁用新的批量提交，恢复可继续派发',async()=>{
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'暂停后续'}));
    expect(await screen.findByRole('button',{name:'恢复派发'})).toBeInTheDocument();expect(screen.getByRole('button',{name:'确认批量生成'})).toBeDisabled();
    expect(fissionBatchApi.control).toHaveBeenCalledWith('batch','pause',undefined);
  });
  it('未就绪条目逐条说明原因，不静默只生成第一条',async()=>{
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'blocked-plan',stage:'generate',total:0,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:[],
      skipped:[{itemId:'item0',reason:'请先确认口播'},{itemId:'item1',reason:'请先确认商品资料'}]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'确认批量生成'}));
    const dialog=await screen.findByRole('dialog');expect(within(dialog).getByText(/素材 1：请先确认口播/)).toBeInTheDocument();
    expect(within(dialog).getByText(/素材 2：请先确认商品资料/)).toBeInTheDocument();expect(within(dialog).getByRole('button',{name:'确认并开始'})).toBeDisabled();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
});
