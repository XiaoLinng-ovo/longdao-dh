import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resourceCenterApi, type ArchiveIssuePage } from '../../services/resource-center-api';
import { ResourceArchiveHealth } from './ResourceArchiveHealth';
const {notify,auth}=vi.hoisted(()=>({notify:vi.fn(),auth:{role:'brand_operator'}}));
vi.mock('../../features/auth/useRole',()=>({useRole:()=>auth}));
vi.mock('../../app/usePlatformState',()=>({useOptionalPlatformState:()=>({notify})}));
vi.mock('../../services/resource-center-api',async original=>({...await original<typeof import('../../services/resource-center-api')>(),resourceCenterApi:{health:vi.fn(),healthIssues:vi.fn(),repairGeneration:vi.fn()}}));
const task={id:'task-one',status:'failed',createdAt:'2026-11-19T01:00:00Z',missingSources:2,recoveryEvents:1,recoveryExhausted:true,attempts:5};
const page=(items:ArchiveIssuePage['items']=[task],next:string|null=null):ArchiveIssuePage=>({items,pageInfo:{hasMore:Boolean(next),nextCursor:next}});
function setup(role:'brand_operator'|'reviewer'='brand_operator'){
  auth.role=role;
  const cache=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}}),close=vi.fn();
  return {cache,close,...render(<MemoryRouter><QueryClientProvider client={cache}><ResourceArchiveHealth scope="space-one" onClose={close}/></QueryClientProvider></MemoryRouter>)};
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.mocked(resourceCenterApi.health).mockResolvedValue({generation:{tasks:1,missingSources:2,exhaustedTasks:1},snapshots:{snapshots:1,failed:1,missing:2,pending:1},checkedAt:'2026-11-19T01:00:00Z'});
  vi.mocked(resourceCenterApi.healthIssues).mockResolvedValue(page());
  vi.mocked(resourceCenterApi.repairGeneration).mockResolvedValue({taskId:task.id,repaired:true});
});
afterEach(()=>vi.restoreAllMocks());
describe('archive health',()=>{
  it('routes missing-output tasks to investigation without offering index repair',async()=>{
    vi.mocked(resourceCenterApi.healthIssues).mockResolvedValue(page([{...task,status:'succeeded',missingSources:0,outputMissing:true}]));
    setup();await screen.findByText('无有效成片，需核查任务');
    expect(screen.queryByRole('button',{name:'修复索引'})).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:'查看任务'})).toHaveAttribute('href','/generation-tasks?taskId=task-one');
  });
  it('reads scoped health without mutation or a historical success toast',async()=>{
    setup();await screen.findByText('自动补偿已停止',{exact:false});
    expect(resourceCenterApi.health).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(resourceCenterApi.healthIssues).toHaveBeenCalledWith('generation',null,expect.any(AbortSignal));
    expect(screen.getByRole('link',{name:'查看任务'})).toHaveAttribute('href','/generation-tasks?taskId=task-one');
    expect(resourceCenterApi.repairGeneration).not.toHaveBeenCalled();expect(notify).not.toHaveBeenCalled();
  });
  it('confirms explicitly, locks duplicates, and notifies only after verified repair acknowledgment',async()=>{
    let resolve!:(value:{taskId:string;repaired:boolean})=>void;
    vi.mocked(resourceCenterApi.repairGeneration).mockReturnValue(new Promise(done=>{resolve=done;}));
    const {cache}=setup();const invalidation=vi.spyOn(cache,'invalidateQueries');
    fireEvent.click(await screen.findByRole('button',{name:'修复索引'}));
    expect(screen.getByRole('region',{name:'确认修复资源索引'})).toHaveTextContent('不重新生成、不扣费');
    expect(resourceCenterApi.repairGeneration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'确认修复'}));
    expect(screen.getByRole('button',{name:'正在修复'})).toBeDisabled();expect(screen.getByRole('button',{name:'关闭'})).toBeDisabled();
    expect(notify).not.toHaveBeenCalled();
    await act(async()=>resolve({taskId:task.id,repaired:true}));
    expect(resourceCenterApi.repairGeneration).toHaveBeenCalledTimes(1);
    expect(resourceCenterApi.repairGeneration).toHaveBeenCalledWith(task.id,expect.any(AbortSignal));
    expect(notify).toHaveBeenCalledWith('资源索引已修复，已移出资源仍保持移出状态',{duration:3500});
    expect(invalidation).toHaveBeenCalledWith({queryKey:['resource-center']});expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
  it('retains failed repair and rejects mismatched acknowledgment without success toast',async()=>{
    vi.mocked(resourceCenterApi.repairGeneration).mockRejectedValueOnce(Error('服务暂不可用')).mockResolvedValueOnce({taskId:'another',repaired:true});
    setup();fireEvent.click(await screen.findByRole('button',{name:'修复索引'}));fireEvent.click(screen.getByRole('button',{name:'确认修复'}));
    await screen.findByText('服务暂不可用',{exact:false});expect(notify).toHaveBeenCalledWith(expect.stringContaining('服务暂不可用'),expect.objectContaining({tone:'error',duration:3500}));
    fireEvent.click(screen.getByRole('button',{name:'确认修复'}));await screen.findByText('未确认索引修复，请重新检查',{exact:false});
    expect(notify.mock.calls.every(([,options])=>options.tone==='error')).toBe(true);
  });
  it('allows review but hides writes from read-only roles',async()=>{
    setup('reviewer');await screen.findByRole('link',{name:'查看任务'});expect(screen.queryByRole('button',{name:'修复索引'})).not.toBeInTheDocument();
  });
  it('shows snapshot failure/missing/pending independently and returns to the frozen snapshot',async()=>{
    vi.mocked(resourceCenterApi.healthIssues).mockImplementation(async kind=>kind==='snapshot'?page([{id:'snapshot-one',name:'历史商品快照',createdAt:task.createdAt,failed:1,missing:2,pending:1}]):page());
    const {close}=setup();await screen.findByRole('button',{name:'修复索引'});
    fireEvent.change(screen.getByLabelText('检查类型'),{target:{value:'snapshot'}});
    await screen.findByText('失败 1 · 缺图 2 · 待处理 1');
    const link=screen.getByRole('link',{name:'查看快照'});expect(link).toHaveAttribute('href','/product-selection?snapshot=snapshot-one');fireEvent.click(link);expect(close).toHaveBeenCalled();
    expect(resourceCenterApi.repairGeneration).not.toHaveBeenCalled();
  });
  it('loads another bounded page and drops confirmation when changing issue kind',async()=>{
    vi.mocked(resourceCenterApi.healthIssues).mockResolvedValueOnce(page([task],'cursor')).mockResolvedValueOnce(page([{...task,id:'second'}]));
    setup();fireEvent.click(await screen.findByRole('button',{name:'加载更多条目'}));await screen.findByText('生成任务 second');
    expect(resourceCenterApi.healthIssues).toHaveBeenLastCalledWith('generation','cursor',expect.any(AbortSignal));
    fireEvent.click(screen.getAllByRole('button',{name:'修复索引'})[0]);
    fireEvent.change(screen.getByLabelText('检查类型'),{target:{value:'snapshot'}});expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
  it('cancels repair after unmount and suppresses late success across scopes',async()=>{
    let resolve!:(value:{taskId:string;repaired:boolean})=>void;
    vi.mocked(resourceCenterApi.repairGeneration).mockReturnValue(new Promise(done=>{resolve=done;}));
    const {unmount}=setup();fireEvent.click(await screen.findByRole('button',{name:'修复索引'}));fireEvent.click(screen.getByRole('button',{name:'确认修复'}));
    const signal=vi.mocked(resourceCenterApi.repairGeneration).mock.calls[0][1]!;unmount();expect(signal.aborted).toBe(true);
    await act(async()=>resolve({taskId:task.id,repaired:true}));expect(notify).not.toHaveBeenCalled();
  });
  it('offers refresh on read failure without claiming the index is healthy',async()=>{
    vi.mocked(resourceCenterApi.health).mockRejectedValueOnce(Error('offline'));
    vi.mocked(resourceCenterApi.healthIssues).mockRejectedValueOnce(Error('offline'));
    setup();await screen.findByText('归档条目读取失败，请重新检查。');expect(screen.queryByText('未发现生成任务索引异常')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'重新检查'}));await screen.findByRole('button',{name:'修复索引'});
  });
});

