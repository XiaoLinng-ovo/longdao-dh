import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDiagnostics } from './TaskDiagnostics';
import { diagnosticsApi, type DiagnosticDetail } from '../../services/generation-diagnostics-api';
vi.mock('../../features/auth/auth-session', () => ({useAuthSession:()=>({session:{id:'admin-1'}})}));

vi.mock('../../services/generation-diagnostics-api', async original => ({
  ...await original<typeof import('../../services/generation-diagnostics-api')>(),
  diagnosticsApi: {list:vi.fn(),options:vi.fn(),get:vi.fn(),save:vi.fn()},
}));

const detail: DiagnosticDetail = {
  id:'task-1',workspaceId:'workspace-1',workspaceName:'测试企业',userId:'user-1',userName:'创建者',type:'product-video',status:'failed',progress:10,
  productName:'服装测试商品',videoTitle:'服装展示素材',provider:'fixture',model:'fixture-video',errorCode:'VIDEO_SUBMISSION_UNCERTAIN',errorMessage:'服务商提交结果待核对',
  updatedAt:'2026-11-26T00:00:00Z',handling:'pending',assigneeId:null,assigneeName:'',version:0,taskRevision:'a'.repeat(32),attempt:{stage:'submit'},
  providerRequestId:'provider-job-1',retryCount:0,transitionMode:'tail-reference',durationSeconds:30,usage:{total_tokens:42},
  recovery:'提交结果待核对，禁止直接重新提交；先核对服务商任务。',shots:[],history:[],events:[],appeals:[{id:'appeal-1',status:'pending'}],
};
const page = (entry='/platform-admin/tasks') => render(<MemoryRouter initialEntries={[entry]}><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><TaskDiagnostics/></QueryClientProvider></MemoryRouter>);
beforeEach(()=>{
  vi.resetAllMocks();
  vi.mocked(diagnosticsApi.list).mockResolvedValue({items:[detail],total:1,pageInfo:{page:1,hasNextPage:false,hasPreviousPage:false}});
  vi.mocked(diagnosticsApi.get).mockResolvedValue(detail);
  vi.mocked(diagnosticsApi.options).mockResolvedValue({workspaces:[{id:'workspace-1',name:'测试企业'}],users:[],admins:[{id:'admin-1',name:'管理员'}]});
  vi.mocked(diagnosticsApi.save).mockResolvedValue({saved:true});
});
describe('TaskDiagnostics',()=>{
  it('shows retained scripts, per-stage journal budgets and uncertain requests without generation actions', async () => {
    vi.mocked(diagnosticsApi.get).mockResolvedValue({ ...detail, structuredGeneration: { pendingScript: true, completedScripts: 1, lastAuditRecovery: { variant: 1, attempt: 3 }, stages: [
      { variant: 1, stage: 'audit', used: 3, limit: 3, failed: 2, formatFailures: 2, uncertain: 0, paths: ['/creativeReview/hook/evidence'] },
      { variant: 2, stage: 'script', used: 1, limit: 3, failed: 0, formatFailures: 0, uncertain: 1, paths: [] },
    ] } });
    page('/platform-admin/tasks?taskId=task-1');
    expect(await screen.findByRole('heading', { name: '脚本生成与恢复' })).toBeVisible();
    expect(screen.getByText(/待审核脚本已保留/)).toBeVisible();
    expect(screen.getByText('最近一次格式恢复：第 1 版，第 3 次审核')).toBeVisible();
    expect(screen.getByText(/调用预算 3\/3/)).toBeVisible();
    expect(screen.getByText('/creativeReview/hook/evidence')).toBeVisible();
    expect(screen.getByText(/刷新或重试不会追加额度/)).toBeVisible();
    expect(screen.getByText(/存在执行结果待核对的请求/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /重试|生成视频|恢复任务/ })).not.toBeInTheDocument();
  });
  it('lists failed pending tasks and applies filters explicitly',async()=>{
    page();await screen.findByRole('table');
    for(const label of ['任务类型','失败阶段','起始时间','结束时间'])expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    expect(diagnosticsApi.list).toHaveBeenCalledWith(expect.objectContaining({status:'failed',handling:'pending',page:1}));
    fireEvent.change(screen.getByLabelText('错误码'),{target:{value:'VIDEO_SUBMISSION_UNCERTAIN'}});
    expect(diagnosticsApi.list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'查询'}));
    await waitFor(()=>expect(diagnosticsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({errorCode:'VIDEO_SUBMISSION_UNCERTAIN',page:1})));
    for(const [filters] of vi.mocked(diagnosticsApi.list).mock.calls)for(const key of ['type','stage','from','to'])expect(filters).not.toHaveProperty(key);
  });
  it('opens the exact task with safe evidence and the existing appeal link but no generation actions',async()=>{
    page('/platform-admin/tasks?taskId=task-1');
    expect(await screen.findByText('provider-job-1')).toBeVisible();
    expect(diagnosticsApi.get).toHaveBeenCalledWith('task-1');
    expect(screen.getByRole('link',{name:/查看工单/})).toHaveAttribute('href','/admin/appeals/appeal-1');
    expect(screen.queryByRole('button',{name:/重试|生成视频|恢复任务/})).not.toBeInTheDocument();
    expect(screen.getByText(detail.recovery)).toBeVisible();
  });
  it('hides provider and model identifiers without removing diagnostic evidence',async()=>{
    const task:DiagnosticDetail={...detail,provider:'openai-compatible',model:'gpt-6.1-sol',attempt:{stage:'submit',model:'fixture-video-model',sourceName:'gpt-6.1-sol connection',provider:'hidden-provider',sourceRevision:0,httpStatus:429,upstreamCode:'RATE_LIMITED',upstreamRequestId:'upstream-request-1'}};
    vi.mocked(diagnosticsApi.list).mockResolvedValue({items:[task],total:1,pageInfo:{page:1,hasNextPage:false,hasPreviousPage:false}});
    vi.mocked(diagnosticsApi.get).mockResolvedValue(task);
    page('/platform-admin/tasks?taskId=task-1');
    expect(await screen.findByText('provider-job-1')).toBeVisible();
    expect(screen.queryByLabelText('模型')).not.toBeInTheDocument();
    expect(screen.queryByText(/openai-compatible|gpt-6\.1-sol|fixture-video-model|hidden-provider/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^(模型|视频模型|配置名称|provider)$/)).not.toBeInTheDocument();
    for(const evidence of ['submit','429','RATE_LIMITED','upstream-request-1',detail.recovery])expect(screen.getByText(evidence)).toBeVisible();
    expect(screen.getByText('配置版本').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('重试次数').nextElementSibling).toHaveTextContent('0');
    fireEvent.click(screen.getByRole('button',{name:'查询'}));
    await waitFor(()=>expect(diagnosticsApi.list).toHaveBeenCalled());
    for(const [filters] of vi.mocked(diagnosticsApi.list).mock.calls)expect(filters).not.toHaveProperty('model');
  });
  it('saves one versioned handling record and never calls a generation API',async()=>{
    let finish!: (result:{saved:boolean})=>void;
    vi.mocked(diagnosticsApi.save).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    page('/platform-admin/tasks?taskId=task-1');await screen.findByText('登记处理结论');
    fireEvent.change(screen.getByLabelText('处理说明'),{target:{value:'已核对服务商任务，等待处理结果'}});
    const button=screen.getByRole('button',{name:'保存处理记录'});
    fireEvent.click(button);fireEvent.click(button);
    await waitFor(()=>expect(diagnosticsApi.save).toHaveBeenCalledTimes(1));
    expect(diagnosticsApi.save).toHaveBeenCalledWith('task-1',expect.objectContaining({version:0,taskRevision:detail.taskRevision,status:'pending',requestKey:expect.any(String)}));
    finish({saved:true});expect(await screen.findByText('处理记录已保存')).toBeVisible();
  });
  it('shows version conflicts without discarding the entered note',async()=>{
    vi.mocked(diagnosticsApi.save).mockRejectedValue(new Error('处理记录已更新，请刷新后重新提交'));
    page('/platform-admin/tasks?taskId=task-1');await screen.findByText('登记处理结论');
    fireEvent.change(screen.getByLabelText('处理说明'),{target:{value:'保留未提交的核查结论'}});
    fireEvent.click(screen.getByRole('button',{name:'保存处理记录'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('处理记录已更新');
    expect(screen.getByLabelText('处理说明')).toHaveValue('保留未提交的核查结论');
  });
  it('handles empty and failed list requests',async()=>{
    vi.mocked(diagnosticsApi.list).mockResolvedValue({items:[],total:0,pageInfo:{page:1,hasNextPage:false,hasPreviousPage:false}});
    const view=page();expect(await screen.findByText('暂无符合条件的任务')).toBeVisible();view.unmount();
    vi.mocked(diagnosticsApi.list).mockRejectedValue(new Error('诊断读取失败'));
    page();expect(await screen.findByRole('alert')).toHaveTextContent('诊断读取失败');
  });
});
