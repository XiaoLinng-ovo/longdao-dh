import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FissionBatchItem } from '../../services/fission-batch-api';
import { defaultPersistedWorkflow } from '../../app/types';
import { FissionCreativeWorkspace, creativeScriptText } from './FissionCreativeWorkspace';
import { FissionTasks, type StoryboardDetail } from './FissionTasks';
import { fallbackRecreationOptions } from './recreation-options';

const { request,factList }=vi.hoisted(()=>({request:vi.fn(),factList:vi.fn()}));
vi.mock('../../services/product-facts-api',()=>({productFactsApi:{list:factList,save:vi.fn()}}));
vi.mock('../../services/fission-pipeline-api',async importOriginal=>({...await importOriginal<typeof import('../../services/fission-pipeline-api')>(),originalFissionApi:{request,uploadImage:vi.fn()}}));
const brief={name:'白色水杯',facts:['容量500ml'],appearance:'白色杯身',prohibitedClaims:'',imageAssetIds:['picture'],revision:'brief-1'};
const plan:StoryboardDetail={title:'新的桌边场景',creativeConcept:'新的产品演示',adaptationNotes:'内部参考拆解',
  shots:[{durationSeconds:5,visual:'新的桌面画面',voiceover:'这是新口播',analysis:'原片分析秘密',videoPrompt:'内部视频提示词',subtitle:'新字幕'}]};
const item:FissionBatchItem={id:'item-1',sourceVideoId:'source-1',productId:'product-1',position:0,count:1,revision:1,draft:{...defaultPersistedWorkflow.fission},tasks:[],storyboardConfirmed:false,state:'pending',completed:0,readiness:'',storyboardToken:null};
function props(){return {item,sourceLoading:false,sourceError:'',busy:false,onDirtyChange:vi.fn(),onDraftChange:vi.fn(),onProductSaved:vi.fn(),onCreate:vi.fn(),onGenerate:vi.fn(),onConfirm:vi.fn(),onCountChange:vi.fn(),notify:vi.fn()};}
describe('运营仿写创作工作区',()=>{
  it('移除整个商品事实与SKU区域，不再请求事实列表',async()=>{
    const p=props();render(<FissionCreativeWorkspace {...p} item={{...item,draft:{...item.draft,storyboard:true,storyboardOutput:plan,productSkuKey:'white-500'}}}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.queryByRole('region',{name:'商品事实与SKU'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'添加事实'})).not.toBeInTheDocument();
    expect(screen.queryByText('授权目录与资料来源')).not.toBeInTheDocument();
    expect(factList).not.toHaveBeenCalled();expect(p.onDirtyChange).not.toHaveBeenCalledWith(true);
  });
  it('将确认审核中和拒绝原因传递到实际分镜操作区，失败后允许重试',async()=>{
    const p=props(),saved={...item,storyboardToken:'a'.repeat(64),draft:{...item.draft,storyboard:true,storyboardOutput:plan}};
    const view=render(<FissionCreativeWorkspace {...p} item={saved} busy confirming/>);
    expect(screen.getByRole('button',{name:'审核确认中…'})).toBeDisabled();
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('正在审核并确认分镜');
    view.rerender(<FissionCreativeWorkspace {...p} item={saved} confirmationError="成稿事实检查未通过：防寒效果缺少依据"/>);
    expect(screen.getByRole('alert',{name:'分镜确认失败原因'})).toHaveTextContent('防寒效果缺少依据');
    await waitFor(()=>expect(screen.getByRole('button',{name:'重试确认分镜'})).toBeEnabled());
    fireEvent.click(screen.getByRole('button',{name:'重试确认分镜'}));
    expect(p.onConfirm).toHaveBeenCalledOnce();expect(p.onGenerate).not.toHaveBeenCalled();
  });
  it('商品入口显示完整逐素材设置，保存到草稿而非公共视频配置',async()=>{
    request.mockImplementation(async(path:string)=>path.endsWith('video-config')?{configId:'video',model:'model',size:'1280x720',durationSeconds:10,connections:[],canEditParameters:true}:brief);
    const p=props(),defaults={...fallbackRecreationOptions,durationSeconds:10,aspectRatio:'16:9' as const};
    render(<FissionCreativeWorkspace {...p} item={{...item,generationOptions:defaults}}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.getByLabelText('画面比例')).toHaveValue('16:9');
    expect(screen.getByLabelText('视频时长')).toHaveValue('10');
    expect(Array.from((screen.getByLabelText('画面比例') as HTMLSelectElement).options,option=>option.value)).toEqual(['9:16','16:9','1:1','3:4','4:3']);
    expect(screen.queryByText('视频参数',{exact:false})).not.toBeInTheDocument();
    expect(screen.queryByLabelText('逐版创作策略')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('发布平台')).not.toBeInTheDocument();
    for(const label of ['输出分辨率','口播与字幕语言','中文配音','转场音效','保留品牌标识'])expect(screen.getByLabelText(label)).toBeEnabled();
    fireEvent.change(screen.getByLabelText('画面比例'),{target:{value:'1:1'}});
    expect(p.onDraftChange).toHaveBeenLastCalledWith({recreationOptions:{...defaults,aspectRatio:'1:1'}});
    expect(request.mock.calls.every(([,method])=>method==='GET')).toBe(true);
    expect(p.onCreate).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();
  });
  it('商品设置变化也会阻止旧脚本确认、成片生成和旧断点重试',async()=>{
    const p={...props(),onRetry:vi.fn()},options={...fallbackRecreationOptions,aspectRatio:'3:4' as const};
    const saved={...item,storyboardOptions:fallbackRecreationOptions,draft:{...item.draft,storyboard:true,storyboardOutput:plan,recreationOptions:options},tasks:[{id:'failed',stage:'storyboard',variant:0,status:'failed',progress:0}]};
    const view=render(<FissionCreativeWorkspace {...p} item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    expect(screen.queryByRole('button',{name:'重试脚本'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
    view.rerender(<FissionCreativeWorkspace {...p} item={{...saved,storyboardOptions:options,storyboardToken:'a'.repeat(64)}}/>);
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeEnabled();
    expect(screen.getByRole('button',{name:'重试脚本'})).toBeEnabled();
  });
  it('品牌待选会锁定脚本操作，取消后恢复且不提交无效设置',async()=>{
    const p=props();render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={{...item,tasks:[{id:"waiting",stage:"storyboard",variant:0,status:"awaiting-confirmation",progress:0}],draft:{...item.draft,storyboard:true,storyboardOutput:plan}}}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    fireEvent.click(screen.getByLabelText('保留品牌标识'));
    expect(screen.getByTestId('content.storyboard.generate')).toBeDisabled();
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'确认后继续'})).toBeDisabled();
    expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);expect(p.onDraftChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'取消品牌图片'}));
    expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled();expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('设置变化不能确认旧脚本或复用旧断点，重新创作仍可用',async()=>{
    const p={...props(),onRetry:vi.fn()},saved={...item,storyboardOptions:fallbackRecreationOptions,draft:{...item.draft,storyboard:true,storyboardOutput:plan,recreationOptions:{...fallbackRecreationOptions,resolution:'1080p' as const}},tasks:[{id:'failed',stage:'storyboard',variant:0,status:'failed',progress:0}]};
    const view=render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    expect(screen.queryByRole('button',{name:'重试脚本'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
    view.rerender(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={{...saved,storyboardOptions:saved.draft.recreationOptions,storyboardToken:'a'.repeat(64)}}/>);
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeEnabled();expect(screen.getByRole('button',{name:'重试脚本'})).toBeEnabled();
    expect(request.mock.calls.every(([,method])=>method==='GET')).toBe(true);
  });
  it('独立复刻对照生成时策略，修改草稿策略不会给旧脚本换标签',async()=>{
    const p=props();
    const saved={...item,count:2,storyboardPolicy:{version:1 as const,variants:['structure' as const,'opening' as const]},draft:{...item.draft,storyboard:true,storyboardOutput:{variants:[plan,plan]},recreationPolicy:{version:1 as const,variants:['scene' as const,'expression' as const]}}};
    const view=render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    fireEvent.click(screen.getByText('版本对照'));
    expect(screen.getByText('脚本策略：结构借鉴')).toBeVisible();expect(screen.getByText('脚本策略：开头变化')).toBeVisible();
    expect(screen.queryByText('脚本策略：场景变化')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('对照基准版本'),{target:{value:'1'}});
    fireEvent.click(screen.getByRole('button',{name:'对照第 1、2 版完整口播'}));
    expect(screen.getByLabelText('对照基准版本')).toHaveValue('0');
    expect(screen.getByRole('region',{name:'全版本脚本核对'})).toHaveTextContent('2 版 · 3 组文本相同 · 0 版待补齐');
    expect(p.onDraftChange).not.toHaveBeenCalled();expect(p.onCreate).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();expect(p.onConfirm).not.toHaveBeenCalled();
    view.rerender(<FissionCreativeWorkspace {...p} item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.queryByText('版本对照')).not.toBeInTheDocument();
    expect(request.mock.calls.every(([,method])=>method==='GET')).toBe(true);
  });
  it('编辑未保存及状态待同步时对照提示真实状态且仍保留原有生成保护',async()=>{
    const p=props();
    const saved={...item,count:3,draft:{...item.draft,storyboard:true,storyboardOutput:{variants:[plan,plan]}}};
    const view=render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    fireEvent.click(screen.getByText('版本对照'));fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.change(screen.getByLabelText('脚本标题'),{target:{value:'未保存的新标题'}});
    expect(screen.getByText(/对照为已有版本/)).toHaveTextContent('脚本版本数量与目标不一致');
    expect(screen.queryByLabelText('第 1 版脚本标题')?.textContent).toBe(plan.title);
    expect(screen.getByRole('region',{name:'全版本脚本核对'})).toHaveTextContent('2 版 · 3 组文本相同 · 0 版待补齐');
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'取消编辑'}));
    view.rerender(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={saved} progressStale/>);
    expect(screen.getByText(/脚本版本数量与目标不一致/)).toHaveTextContent('任务状态待同步');
    expect(p.onDraftChange).not.toHaveBeenCalled();expect(p.onCreate).not.toHaveBeenCalled();
  });
  it('独立复刻逐版保存策略，旧脚本方向不一致时禁止确认但可重新创作',async()=>{
    const p=props();
    const saved={...item,productId:null,count:2,draft:{...item.draft,storyboard:true,storyboardOutput:{variants:[plan,plan]}}};
    const view=render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={saved}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.getByLabelText('版本 1 策略')).toHaveValue('structure');
    fireEvent.change(screen.getByLabelText('版本 2 策略'),{target:{value:'scene'}});
    const recreationPolicy={version:1 as const,variants:['structure','scene'] as const};
    expect(p.onDraftChange).toHaveBeenCalledWith({recreationPolicy});
    const updated={...saved,draft:{...saved.draft,recreationPolicy:{...recreationPolicy,variants:[...recreationPolicy.variants]}}};
    view.rerender(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={updated}/>);
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('版本策略已变化');
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled();
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
    view.rerender(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={{...updated,storyboardPolicy:updated.draft.recreationPolicy,storyboardToken:'a'.repeat(64)}}/>);
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.getByLabelText('版本 2 策略')).toBeDisabled();
    expect(p.onCreate).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();
  });
  it('商品模式不显示策略，已有成片任务锁定独立复刻策略',async()=>{
    const p=props();const view=render(<FissionCreativeWorkspace {...p}/>);
    expect(screen.queryByLabelText('逐版创作策略')).not.toBeInTheDocument();
    view.rerender(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={{...item,tasks:[{id:'video',stage:'generate',variant:1,status:'failed',progress:0}]}}/>);
    await waitFor(()=>expect(screen.getByLabelText('版本 1 策略')).toBeDisabled());
  });
  beforeEach(()=>{vi.resetAllMocks();factList.mockResolvedValue({canEdit:true,records:[]});request.mockImplementation(async(path:string)=>{if(path.endsWith('video-config'))throw new Error('未配置视频模型');return brief;});});
  it('草稿校验不通过时显示具体原因，允许编辑保存但不提交分镜确认',async()=>{
    const p=props(),reason='第 1 个镜头的口播有 30 字，超出阅读预算；5 秒最多 25 字，请精简口播或延长时长';
    const saved={...item,readiness:reason,draft:{...item.draft,storyboard:true,storyboardOutput:plan}};
    const view=render(<FissionCreativeWorkspace {...p} item={saved}/>);
    await waitFor(()=>expect(screen.getByRole('button',{name:'编辑脚本'})).toBeEnabled());
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent(reason);
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));
    expect(p.onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.change(screen.getByLabelText('口播'),{target:{value:'缩短后的口播'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    expect(p.onDraftChange).toHaveBeenCalledWith({storyboard:true,storyboardOutput:{...plan,shots:[{...plan.shots![0],voiceover:'缩短后的口播'}]}});
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    const corrected=p.onDraftChange.mock.calls[0][0];
    await waitFor(()=>expect(screen.queryByTestId('content.storyboard.edit-panel')).not.toBeInTheDocument());
    view.rerender(<FissionCreativeWorkspace {...p} item={{...saved,readiness:'',storyboardToken:'a'.repeat(64),draft:{...saved.draft,...corrected}}}/>);
    expect(screen.getByLabelText('分镜确认状态')).not.toHaveTextContent(reason);
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));
    expect(p.onConfirm).toHaveBeenCalledOnce();
    expect(p.onCreate).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();
  });
  it('未取得可确认状态且无具体原因时阻止空凭据请求，仍可编辑',async()=>{
    const p=props();render(<FissionCreativeWorkspace {...p} item={{...item,draft:{...item.draft,storyboard:true,storyboardOutput:plan}}}/>);
    await waitFor(()=>expect(screen.getByRole('button',{name:'编辑脚本'})).toBeEnabled());
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('分镜暂不可确认，请刷新后重试');
  });
  it('进入、刷新渲染和切换来源不自动创建任务，缺少视频配置仍可生成脚本',async()=>{
    const p=props();const view=render(<FissionCreativeWorkspace {...p}/>);
    const button=screen.getByTestId('content.storyboard.generate');
    await waitFor(()=>expect(button).toBeEnabled());
    view.rerender(<FissionCreativeWorkspace {...p}/>);
    view.rerender(<FissionCreativeWorkspace {...p} item={{...item,id:'item-2',sourceVideoId:'source-2'}}/>);
    expect(p.onCreate).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();
    expect(request.mock.calls.every(([,method])=>method==='GET')).toBe(true);
    fireEvent.click(button);expect(p.onCreate).toHaveBeenCalledOnce();
  });
  it('只呈现新脚本、完整新口播，不呈现内部参考拆解和原始提示词',async()=>{
    render(<FissionCreativeWorkspace {...props()} item={{...item,draft:{...item.draft,storyboard:true,storyboardOutput:plan}}}/>);
    expect(screen.getByRole('region',{name:'完整新口播'})).toHaveTextContent('这是新口播');
    for(const hidden of ['内部参考拆解','内部逻辑','原片分析秘密','内部视频提示词'])expect(screen.queryByText(hidden)).not.toBeInTheDocument();
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
  });
  it('导出包含新口播和分镜，不包含内部分析',()=>{
    const text=creativeScriptText(plan);expect(text).toContain('这是新口播');expect(text).toContain('新的桌面画面');
    for(const hidden of ['内部参考拆解','内部逻辑','原片分析秘密','内部视频提示词'])expect(text).not.toContain(hidden);
  });
  it('创作工作区接入后端节点百分比，成功和失败均实时反映在原位置',async()=>{
    const reference={id:'ref',stage:'transcript',variant:0,status:'running',progress:60,
      progressInfo:{kind:'units',stage:'等待参考视频理解结果',completed:3,total:5,unit:'步'}};
    const board={id:'board',stage:'storyboard',variant:0,status:'queued',progress:0};
    const p=props();
    const view=render(<FissionCreativeWorkspace {...p} item={{...item,tasks:[reference,board]}}/>);
    expect(screen.getByRole('progressbar',{name:'参考视频理解进度'})).toHaveAttribute('aria-valuenow','60');
    expect(screen.getByRole('progressbar',{name:'新脚本创作进度'})).toHaveAttribute('aria-valuenow','0');
    view.rerender(<FissionCreativeWorkspace {...p} item={{...item,tasks:[{...reference,status:'succeeded'},
      {...board,status:'failed',progressInfo:{kind:'units',stage:'已校验1版',completed:1,total:3,unit:'步'},error:'模型服务不可用'}]}}/>);
    expect(screen.getByRole('progressbar',{name:'参考视频理解进度'})).toHaveAttribute('aria-valuenow','100');
    expect(screen.getByRole('progressbar',{name:'新脚本创作进度'})).toHaveAttribute('aria-valuenow','33');
    expect(screen.getByRole('alert')).toHaveTextContent('模型服务不可用');
    await waitFor(()=>expect(request).toHaveBeenCalled());
  });
  it.each(['queued','running','failed','succeeded','cancelled'])('视频制作 %s 状态仅在分镜及制作按钮下方显示，脚本进度仍在上方',async status=>{
    const reference={id:'ref',stage:'transcript',variant:0,status:'succeeded',progress:100};
    const board={id:'board',stage:'storyboard',variant:0,status:'succeeded',progress:100};
    const generation={id:'video',stage:'generate',variant:0,status,progress:40,progressInfo:{kind:'units',stage:'视频制作',completed:2,total:5,unit:'步'},error:status==='failed'?'视频网关暂不可用':undefined};
    const p=props();
    const view=render(<FissionCreativeWorkspace {...p} item={{...item,draft:{...item.draft,storyboard:true,storyboardOutput:plan},tasks:[reference,board,generation]}}/>);
    await waitFor(()=>expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled());
    const storyboard=screen.getByTestId('content.storyboard.table');
    const button=screen.getByRole('button',{name:'确认并制作视频'});
    const activity=screen.getByTestId('content.stage.generate');
    expect(screen.getAllByTestId('content.stage.generate')).toHaveLength(1);
    expect(screen.getByTestId('content.stage.storyboard').compareDocumentPosition(storyboard)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(storyboard.compareDocumentPosition(activity)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.compareDocumentPosition(activity)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(activity).toHaveAttribute('data-state',status);
    expect(screen.getByRole('progressbar',{name:'视频制作进度'})).toHaveAttribute('aria-valuenow',status==='succeeded'?'100':status==='queued'?'0':'40');
    if(status==='failed')expect(screen.getByRole('alert')).toHaveTextContent('视频网关暂不可用');
    view.rerender(<FissionCreativeWorkspace {...p} progressStale item={{...item,tasks:[reference,board,generation]}}/>);
    expect(screen.getByTestId('content.stage.generate')).toHaveTextContent('状态待同步');
    expect(screen.getByTestId('content.storyboard.generate').compareDocumentPosition(screen.getByTestId('content.stage.generate'))&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(()=>expect(request).toHaveBeenCalled());
  });
  it('编辑第二版时保留第一版，编辑期间不可确认分镜',async()=>{
    const save=vi.fn();const first={...plan,title:'第一版'};const second={...plan,title:'第二版'};
    render(<FissionTasks storyboard operatorMode storyboardDetail={{variants:[first,second]}} targetCount={2} onStoryboard={vi.fn()} onStoryboardSave={save} onStoryboardConfirm={vi.fn()}/>);
    fireEvent.click(screen.getByRole('tab',{name:'脚本 2'}));
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    fireEvent.change(screen.getByLabelText('脚本标题'),{target:{value:'运营修改第二版'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].variants[0]).toEqual(first);expect(save.mock.calls[0][0].variants[1].title).toBe('运营修改第二版');
  });
it('编辑期间锁定版本数量、重新生成和版本切换，取消后恢复',()=>{
    const onCreate=vi.fn(),onCountChange=vi.fn();
    render(<FissionTasks storyboard operatorMode aiOriginal storyboardDetail={{variants:[plan,{...plan,title:'第二版'}]}} targetCount={2} onCountChange={onCountChange} onStoryboard={onCreate} onStoryboardSave={vi.fn()} onStoryboardConfirm={vi.fn()}/>);
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('分镜待确认');
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('未保存修改');
    expect(screen.getByTestId('content.storyboard.generate')).toBeDisabled();
    expect(screen.getByTestId('content.storyboard.count')).toBeDisabled();
    expect(screen.getByRole('tab',{name:'脚本 2'})).toBeDisabled();
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'取消编辑'}));
    expect(screen.getByTestId('content.storyboard.generate')).toBeEnabled();
    expect(screen.getByTestId('content.storyboard.count')).toBeEnabled();
  });
  it('未补齐版本不可确认，已确认时显示本条素材全部版本的状态',()=>{
    const p={storyboard:true,operatorMode:true,storyboardDetail:plan,targetCount:2,onStoryboard:vi.fn(),onStoryboardConfirm:vi.fn()};
    const view=render(<FissionTasks {...p}/>);
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('版本数量与目标不一致');
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    view.rerender(<FissionTasks {...p} storyboardDetail={{variants:[plan,plan]}} storyboardConfirmed/>);
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('本条素材的 2 版分镜已确认');
    const tab=screen.getByRole('tab',{name:'脚本 1'});
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby',tab.id);
    expect(tab).toHaveAttribute('aria-controls',screen.getByRole('tabpanel').id);
  });
  it('即使旧分镜已确认，资料未保存或任务待同步也不能制作视频',async()=>{
    request.mockImplementation(async(path:string)=>path.endsWith('video-config')?{configId:'video',model:'model',connections:[],durationSeconds:5,size:'720x1280',canEdit:false}:brief);
    const p=props();
    const confirmed={...item,storyboardConfirmed:true,draft:{...item.draft,storyboard:true,storyboardOutput:plan}};
    const view=render(<FissionCreativeWorkspace {...p} item={confirmed}/>);
    await waitFor(()=>expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeEnabled());
    fireEvent.change(screen.getByLabelText('商品名称'),{target:{value:'未保存名称'}});
    expect(screen.getByRole('button',{name:'确认并制作视频'})).toBeDisabled();
    expect(screen.getByLabelText('视频制作待办')).toHaveTextContent('主体资料尚未保存');
    view.rerender(<FissionCreativeWorkspace {...p} item={confirmed} progressStale/>);
    expect(screen.getByLabelText('视频制作待办')).toHaveTextContent('任务状态待同步');
    expect(p.onGenerate).not.toHaveBeenCalled();
  });
  it('文本相同核对仅供人工检查，不增加付费提交也不替代已有确认条件',async()=>{
    request.mockImplementation(async(path:string)=>path.endsWith('video-config')?{configId:'video',model:'model',connections:[],durationSeconds:5,size:'720x1280',canEdit:false}:brief);
    const p=props();
    const confirmed={...item,count:2,storyboardConfirmed:true,draft:{...item.draft,storyboard:true,storyboardOutput:{variants:[plan,plan]}}};
    render(<FissionCreativeWorkspace {...p} recreationSessionId="session" item={confirmed}/>);
    const generate=screen.getByRole('button',{name:'确认并制作视频'});
    await waitFor(()=>expect(generate).toBeEnabled());
    fireEvent.click(screen.getByText('版本对照'));
    expect(screen.getByRole('region',{name:'全版本脚本核对'})).toHaveTextContent('3 组文本相同');
    fireEvent.click(screen.getByRole('button',{name:'对照第 1、2 版完整口播'}));
    expect(generate).toBeEnabled();
    expect(p.onDraftChange).not.toHaveBeenCalled();expect(p.onGenerate).not.toHaveBeenCalled();expect(p.onConfirm).not.toHaveBeenCalled();
    expect(request.mock.calls.every(([,method])=>method==='GET')).toBe(true);
  });
  it('只提示缺失的必写卖点，运营可删除要求再明确继续',async()=>{
    const p=props();
    const waiting={...item,draft:{...item.draft,requiredFacts:['材质未核实','容量500ml']},tasks:[
      {id:'ref',stage:'transcript',status:'succeeded',variant:0,progress:100,referenceCoverage:{mode:'partial-audio' as const,omittedSegments:12}},
      {id:'board',stage:'storyboard',status:'awaiting-confirmation',variant:0,progress:0,missingFacts:['材质未核实']},
    ]};
    const view=render(<FissionCreativeWorkspace {...p} item={waiting}/>);
    expect(screen.getByText(/缺少已确认依据：材质未核实/)).not.toHaveTextContent('容量500ml');
    expect(screen.getByText(/已跳过 12 段存疑口播/)).toBeInTheDocument();
    await waitFor(()=>expect(screen.getByRole('button',{name:'确认后继续'})).toBeEnabled());
    fireEvent.click(screen.getByRole('button',{name:'删除必写卖点：材质未核实'}));
    expect(p.onDraftChange).toHaveBeenCalledWith({requiredFacts:['容量500ml']});
    expect(p.onCreate).not.toHaveBeenCalled();
    view.rerender(<FissionCreativeWorkspace {...p} item={{...waiting,draft:{...waiting.draft,requiredFacts:['容量500ml']}}}/>);
    expect(screen.queryByText(/缺少已确认依据：材质未核实/)).not.toBeInTheDocument();
    expect(screen.getByText('必写卖点已调整，请确认后继续脚本创作。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'确认后继续'}));
    expect(p.onCreate).toHaveBeenCalledOnce();
  });
});
