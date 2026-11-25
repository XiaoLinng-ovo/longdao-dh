import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FissionBatchWorkspace } from './FissionBatchWorkspace';
import { defaultPersistedWorkflow } from '../../app/types';
import { fissionBatchApi, type FissionBatch } from '../../services/fission-batch-api';

vi.mock('../../services/fission-batch-api',()=>{const api={create:vi.fn(),get:vi.fn()};return {fissionBatchApi:api,createFissionBatchClient:()=>api};});
vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({session:{id:'operator',workspaceId:'workspace'}})}));
vi.mock('../../services/api-client',()=>({apiBaseUrl:'',apiMode:'server',apiClient:{videos:{getFissionSource:vi.fn()}}}));
vi.mock('../../services/data/query-hooks',()=>({useVideoMaterialsQuery:()=>({data:[]})}));
vi.mock('./FissionResults',()=>({FissionResults:()=>null}));
vi.mock('./FissionCreativeWorkspace',()=>({FissionCreativeWorkspace:({item,progressStale}:any)=><div data-testid="progress-state" data-stale={progressStale}>{item.tasks[0]?.status}</div>}));

const fixture=():FissionBatch=>({id:'batch',status:'running',paused:false,stopped:false,planned:1,completed:0,items:[{
  id:'item',sourceVideoId:'video',productId:'product',position:0,count:1,revision:1,draft:{...defaultPersistedWorkflow.fission},
  state:'analyzing',completed:0,readiness:'',storyboardToken:null,storyboardConfirmed:false,
  tasks:[{id:'reference',stage:'transcript',variant:0,status:'running',progress:60,
    progressInfo:{kind:'units',stage:'等待理解结果',completed:3,total:5,unit:'步'}}],
}]});
let client:QueryClient;
let batch:FissionBatch;
const notify=vi.fn();
function open(){
  client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  return render(<MemoryRouter><QueryClientProvider client={client}><FissionBatchWorkspace
    state={{...defaultPersistedWorkflow,selectedVideoIds:['video']}} notify={notify}/></QueryClientProvider></MemoryRouter>);
}
beforeEach(()=>{
  vi.resetAllMocks();batch=fixture();
  vi.mocked(fissionBatchApi.create).mockImplementation(async()=>structuredClone(batch));
  vi.mocked(fissionBatchApi.get).mockImplementation(async()=>structuredClone(batch));
});
afterEach(()=>{client?.clear();focusManager.setFocused(undefined);});

describe('裂变任务状态同步',()=>{
  it('未聚焦页面仍自动轮询失败状态并通知，重复读取不重复通知',async()=>{
    open();await screen.findByText('running');
    await waitFor(()=>expect(fissionBatchApi.get).toHaveBeenCalled());
    focusManager.setFocused(false);
    batch.items[0].tasks[0]={...batch.items[0].tasks[0],status:'failed',error:'视觉模型连接中断'};
    batch.items[0].state='failed';
    await waitFor(()=>expect(screen.getByTestId('progress-state')).toHaveTextContent('failed'),{timeout:4000});
    expect(notify).toHaveBeenCalledExactlyOnceWith('素材 1：视觉模型连接中断');
    await act(async()=>{await client.refetchQueries({queryKey:['fission-batch']});});
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('轮询失败明确提示旧进度，恢复后清除过期标记',async()=>{
    open();await screen.findByText('running');
    await waitFor(()=>expect(fissionBatchApi.get).toHaveBeenCalled());
    vi.mocked(fissionBatchApi.get).mockRejectedValueOnce(new Error('网络中断'));
    await act(async()=>{await client.refetchQueries({queryKey:['fission-batch']});});
    expect(await screen.findByRole('alert')).toHaveTextContent('任务状态同步失败，当前显示最后一次读取的进度');
    expect(screen.getByTestId('progress-state')).toHaveAttribute('data-stale','true');
    await act(async()=>{await client.refetchQueries({queryKey:['fission-batch']});});
    await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByTestId('progress-state')).toHaveAttribute('data-stale','false');
  });
});
