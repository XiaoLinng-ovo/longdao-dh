import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FissionBatchWorkspace } from './FissionBatchWorkspace';
import { defaultPersistedWorkflow } from '../../app/types';
import { fissionBatchApi, type FissionBatch } from '../../services/fission-batch-api';

vi.mock('../../services/fission-batch-api',()=>({fissionBatchApi:{restore:vi.fn(),get:vi.fn(),save:vi.fn(),plan:vi.fn(),commit:vi.fn(),control:vi.fn(),confirmStoryboard:vi.fn()}}));
vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({session:{id:'user',workspaceId:'workspace'}})}));
vi.mock('../../services/api-client',()=>({apiBaseUrl:'',apiMode:'server',apiClient:{videos:{getFissionSource:vi.fn(async(id:string)=>({material:{id,title:'Source '+id}}))}}}));
vi.mock('./FissionResults',()=>({FissionResults:({generatedMaterials}:any)=><>{generatedMaterials.map((material:any)=><span key={material.id}>{material.title}</span>)}</>}));
vi.mock('./FissionCreativeWorkspace',()=>({FissionCreativeWorkspace:(props:any)=><section data-testid="batch-child" data-busy={props.busy}>
  <h3>{props.item.sourceVideoId}</h3><span>{props.item.draft.requiredFacts?.[0]??'No saved draft'}</span>
  <button onClick={()=>props.onDraftChange({requiredFacts:['Draft '+props.item.sourceVideoId]})}>编辑当前草稿</button>
  <button onClick={()=>props.onDirtyChange(true)}>商品资料未保存</button>
  <button onClick={props.onGenerate}>制作视频</button>
</section>}));

const makeBatch=():FissionBatch=>({id:'batch',status:'waiting',paused:false,stopped:false,planned:2,completed:0,items:[0,1].map(i=>({
  id:'item'+i,sourceVideoId:'video'+i,productId:'product'+i,position:i,count:1,revision:1,draft:{} as any,state:'pending',completed:0,readiness:'待准备',storyboardToken:null,storyboardConfirmed:false,
  source:{title:'素材标题'+i,creatorName:'达人',platform:'抖音',productName:'商品'+i,available:true},tasks:[],
}))});
let batch:FissionBatch;
function open(){const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});return render(<MemoryRouter><QueryClientProvider client={client}><FissionBatchWorkspace state={{...defaultPersistedWorkflow,selectedVideoIds:['video0','video1']}} notify={vi.fn()}/></QueryClientProvider></MemoryRouter>);}
describe('多素材裂变工作台',()=>{
  it('重登后按固定链接读取原批次和旧成片，不会重新创建任务',async()=>{
    const historical=makeBatch();
    historical.title='历史创作';historical.recreationSessionId='recreation';
    historical.items[0].outputs=[{id:'prior-output',taskId:'prior-success',variant:1}];
    historical.items[0].tasks=[{id:'latest-failure',stage:'generate',variant:1,status:'failed',progress:10}];
    vi.mocked(fissionBatchApi.get).mockResolvedValue(historical);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    render(<MemoryRouter initialEntries={['/content-fission/batches/batch']}><QueryClientProvider client={client}><Routes><Route path="/content-fission/batches/:batchId" element={<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={vi.fn()}/>}/></Routes></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByRole('heading',{name:'历史创作'})).toBeInTheDocument();
    expect(await screen.findByText(/Source prior-output/)).toBeInTheDocument();
    expect(fissionBatchApi.get).toHaveBeenCalledWith('batch');
    expect(fissionBatchApi.restore).not.toHaveBeenCalled();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it.each(['create','generate'] as const)('%s 核对与确认提交期间显示真实等待进度', async stage=>{
    let resolvePlan!:(value:any)=>void,resolveCommit!:(value:FissionBatch)=>void;
    vi.mocked(fissionBatchApi.plan).mockReturnValue(new Promise(resolve=>{resolvePlan=resolve;}));
    vi.mocked(fissionBatchApi.commit).mockReturnValue(new Promise(resolve=>{resolveCommit=resolve;}));
    open();await screen.findByText('素材标题0');
    const button=stage==='create'?'生成所选仿写脚本':'确认批量生成';
    fireEvent.click(screen.getByRole('button',{name:button}));
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(document.querySelector('.loading-phone')).not.toBeNull();
    expect(screen.getByTestId('batch-child')).toHaveAttribute('data-busy','true');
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
    fireEvent.click(screen.getByRole('button',{name:'生成所选仿写脚本'}));
    await waitFor(()=>expect(fissionBatchApi.plan).toHaveBeenCalled());
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    await act(async()=>rejectPlan(new Error('服务暂不可用')));
    expect(screen.getByRole('alert')).toHaveTextContent('服务暂不可用');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'生成所选仿写脚本'})).toBeEnabled();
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
  it('重新开始需要确认，失败重试使用同一幂等键并打开新创作',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    open();await screen.findByText('素材标题0');
    const button=screen.getByRole('button',{name:'重新开始'});
    fireEvent.click(button);expect(fissionBatchApi.restore).toHaveBeenCalledTimes(1);
    vi.mocked(fissionBatchApi.restore).mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce({...makeBatch(),id:'new-batch'});
    fireEvent.click(button);expect(await screen.findByRole('alert')).toHaveTextContent('连接中断');
    const key=vi.mocked(fissionBatchApi.restore).mock.calls[1][1];
    fireEvent.click(button);
    await waitFor(()=>expect(fissionBatchApi.restore).toHaveBeenCalledTimes(3));
    expect(fissionBatchApi.restore).toHaveBeenLastCalledWith(['video0','video1'],key,undefined,undefined,true,undefined);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('旧任务和成果会保留'));
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('重新开始前阻止丢失未保存的商品资料',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);open();await screen.findByText('素材标题0');
    fireEvent.click(screen.getByRole('button',{name:'商品资料未保存'}));fireEvent.click(screen.getByRole('button',{name:'重新开始'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('未保存修改');expect(fissionBatchApi.restore).toHaveBeenCalledTimes(1);
  });
  it('重新开始切换到新创作并重置旧素材的选择',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);
    batch.recreationSessionId='recreation';batch.items[0].draft={requiredFacts:['旧草稿']} as any;
    const fresh=makeBatch();fresh.id='new-batch';fresh.recreationSessionId='recreation';fresh.title='新创作';
    fresh.items=fresh.items.map(i=>({...i,id:'new-'+i.id}));
    vi.mocked(fissionBatchApi.get).mockImplementation(async id=>structuredClone(id==='new-batch'?fresh:batch));
    vi.mocked(fissionBatchApi.restore).mockResolvedValue(fresh);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    render(<MemoryRouter initialEntries={['/content-fission/batches/batch']}><QueryClientProvider client={client}><Routes><Route path="/content-fission/batches/:batchId" element={<FissionBatchWorkspace state={defaultPersistedWorkflow} notify={vi.fn()}/>}/></Routes></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByText('旧草稿')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox',{name:'选择素材1'}));
    fireEvent.click(screen.getByRole('button',{name:'重新开始'}));
    expect(await screen.findByRole('heading',{name:'新创作'})).toBeInTheDocument();
    expect(screen.getByRole('checkbox',{name:'选择素材1'})).toBeChecked();
    expect(screen.getByRole('checkbox',{name:'选择素材2'})).toBeChecked();
    expect(screen.getByText('No saved draft')).toBeInTheDocument();
    expect(fissionBatchApi.restore).toHaveBeenCalledWith(['video0','video1'],expect.any(String),undefined,undefined,true,'recreation');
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
    const alert=await screen.findByRole('alert');expect(alert).toHaveTextContent('素材 1：请先确认口播');
    expect(alert).toHaveTextContent('素材 2：请先确认商品资料');expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fissionBatchApi.commit).not.toHaveBeenCalled();
  });
  it('已有成片任务失败时从再次生成进入恢复确认，不重复创建成片',async()=>{
    for(const item of batch.items)item.tasks=[{id:'failed-'+item.id,stage:'generate',variant:1,status:'failed',progress:0}];
    vi.mocked(fissionBatchApi.plan).mockResolvedValue({operationId:'retry-op',stage:'retry',total:2,durationSeconds:5,maxCredits:0,available:null,committed:false,
      specs:batch.items.map(i=>({itemId:i.id,stage:'generate',variant:1})),skipped:[]});
    open();await screen.findByText('素材标题0');fireEvent.click(screen.getByRole('button',{name:'确认批量生成'}));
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
