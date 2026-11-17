import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FissionBatchItem } from '../../services/fission-batch-api';
import { defaultPersistedWorkflow } from '../../app/types';
import { FissionCreativeWorkspace, creativeScriptText } from './FissionCreativeWorkspace';
import { FissionTasks, type StoryboardDetail } from './FissionTasks';

const { request }=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../../services/fission-pipeline-api',()=>({originalFissionApi:{request,uploadImage:vi.fn()}}));
const brief={name:'白色水杯',facts:['容量500ml'],appearance:'白色杯身',prohibitedClaims:'',imageAssetIds:['picture'],revision:'brief-1'};
const plan:StoryboardDetail={title:'新的桌边场景',creativeConcept:'新的产品演示',adaptationNotes:'内部参考拆解',
  shots:[{durationSeconds:5,visual:'新的桌面画面',voiceover:'这是新口播',analysis:'原片分析秘密',videoPrompt:'内部视频提示词',subtitle:'新字幕'}]};
const item:FissionBatchItem={id:'item-1',sourceVideoId:'source-1',productId:'product-1',position:0,count:1,revision:1,draft:{...defaultPersistedWorkflow.fission},tasks:[],storyboardConfirmed:false,state:'pending',completed:0,readiness:'',storyboardToken:null};
function props(){return {item,sourceLoading:false,sourceError:'',busy:false,onDirtyChange:vi.fn(),onDraftChange:vi.fn(),onProductSaved:vi.fn(),onCreate:vi.fn(),onGenerate:vi.fn(),onConfirm:vi.fn(),onCountChange:vi.fn(),notify:vi.fn()};}
describe('运营仿写创作工作区',()=>{
  beforeEach(()=>{vi.resetAllMocks();request.mockImplementation(async(path:string)=>{if(path.endsWith('video-config'))throw new Error('未配置视频模型');return brief;});});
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
    expect(screen.getByRole('button',{name:'制作视频并确认费用'})).toBeDisabled();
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
    const button=screen.getByRole('button',{name:'制作视频并确认费用'});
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
    expect(screen.getByRole('button',{name:'确认并保存分镜'})).toBeDisabled();
    fireEvent.change(screen.getByLabelText('脚本标题'),{target:{value:'运营修改第二版'}});
    fireEvent.click(screen.getByRole('button',{name:'保存脚本修改'}));
    await waitFor(()=>expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].variants[0]).toEqual(first);expect(save.mock.calls[0][0].variants[1].title).toBe('运营修改第二版');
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
