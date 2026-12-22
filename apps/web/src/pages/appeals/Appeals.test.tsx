import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {beforeEach,expect,it,vi} from 'vitest';
import {AppealEntry} from './AppealEntry';
import {AppealDetailPage,AppealsPage} from './AppealPages';
import {MessageCenter,NotificationInbox} from './MessageCenter';
import {appealsApi} from '../../services/appeals-api';
import {registerWorkflowLeaveGuard} from '../../services/workflow-leave-guard';
vi.mock('../../features/auth/auth-session',()=>({useOptionalAuthSession:()=>({mode:'server',session:{id:'user',workspaceId:'workspace'}}),useAuthSession:()=>({mode:'server',session:{id:'user',workspaceId:'workspace'}})}));
vi.mock('../../services/appeals-api',async original=>({...await original<typeof import('../../services/appeals-api')>(),appealsApi:{list:vi.fn(),get:vi.fn(),event:vi.fn(),create:vi.fn(),notifications:vi.fn(),read:vi.fn(),anomalies:vi.fn(),usage:vi.fn(),adjustment:vi.fn()}}));
const detail={id:'appeal',taskId:'task',category:'billing',description:'Video failed with charge question',status:'processing',version:2,assigneeId:null,createdAt:'2026-11-23T01:00:00Z',updatedAt:'2026-11-23T01:00:00Z',events:[{id:'event',action:'processing',message:'正在核对算力流水',public:true,createdAt:'2026-11-23T01:00:00Z'}],usage:[],adjustments:[],attachments:[],canAccessTask:true,taskLink:'/generation-tasks?taskId=task',batch:null,feeMode:'manual'} as any;
function open(node:React.ReactNode,path='/appeals/appeal'){
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes><Route path="/appeals/:id" element={node}/><Route path="/messages" element={node}/><Route path="/test" element={node}/></Routes></MemoryRouter></QueryClientProvider>);
}
beforeEach(()=>{
  vi.clearAllMocks();HTMLDialogElement.prototype.showModal=vi.fn(function(this:HTMLDialogElement){this.setAttribute('open','');});HTMLDialogElement.prototype.close=vi.fn(function(this:HTMLDialogElement){this.removeAttribute('open');});
  vi.mocked(appealsApi.list).mockResolvedValue({items:[],total:0,page:1});vi.mocked(appealsApi.get).mockResolvedValue(detail);vi.mocked(appealsApi.event).mockResolvedValue(detail);vi.mocked(appealsApi.create).mockResolvedValue(detail);vi.mocked(appealsApi.anomalies).mockResolvedValue({items:[]});
  vi.mocked(appealsApi.notifications).mockResolvedValue({items:[{id:'n1',appealId:'appeal',title:'申诉进度已更新',readAt:null,createdAt:'2026-11-23T01:00:00Z'}],unread:1,total:1,page:1});vi.mocked(appealsApi.read).mockResolvedValue({saved:true});
});
it('申诉提交前先检查已有工单，提交不触发生成操作',async()=>{
  open(<AppealEntry taskId="task"/>,'/test');fireEvent.click(screen.getByRole('button',{name:'申诉 / 查看进度'}));
  await screen.findByRole('heading',{name:'任务异常申诉'});
  fireEvent.change(screen.getByLabelText('问题说明'),{target:{value:'第一段成功后没有生成完整视频'}});
  fireEvent.change(screen.getByLabelText('问题类型'),{target:{value:'partial'}});
  fireEvent.click(screen.getByRole('button',{name:'提交申诉'}));
  await waitFor(()=>expect(appealsApi.create).toHaveBeenCalledWith('task','partial','第一段成功后没有生成完整视频',expect.any(String)));
});
it('存在未关闭工单时不再次打开提交弹窗',async()=>{
  vi.mocked(appealsApi.list).mockResolvedValue({items:[detail],total:1,page:1});
  open(<AppealEntry taskId="task"/>,'/test');fireEvent.click(screen.getByRole('button',{name:'申诉 / 查看进度'}));
  await waitFor(()=>expect(appealsApi.list).toHaveBeenCalledWith(false,{taskId:'task'}));
  expect(screen.queryByRole('heading',{name:'任务异常申诉'})).not.toBeInTheDocument();expect(appealsApi.create).not.toHaveBeenCalled();
});
it('打开消息列表不标记已读，点击单条才写已读',async()=>{
  open(<NotificationInbox/>,'/messages');await screen.findByRole('button',{name:/申诉进度已更新/});expect(appealsApi.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/申诉进度已更新/}));await waitFor(()=>expect(appealsApi.read).toHaveBeenCalledWith('n1'));
});
it('全部已读是明确操作，保留我的申诉固定入口',async()=>{
  open(<NotificationInbox/>,'/messages');const button=await screen.findByRole('button',{name:'全部已读'});await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);await waitFor(()=>expect(appealsApi.read).toHaveBeenCalledWith(undefined));expect(screen.getByRole('link',{name:'我的申诉'})).toHaveAttribute('href','/appeals');
});
it('消息中心仅显示一个我的申诉入口并保留页面切换保护',async()=>{
  const guard=vi.fn(async()=>{throw new Error('请先保存当前编辑');});
  const unregister=registerWorkflowLeaveGuard(guard);
  try {
    open(<MessageCenter/>,'/messages');
    await screen.findByRole('button',{name:/申诉进度已更新/});
    expect(screen.getAllByRole('link',{name:'我的申诉'})).toHaveLength(1);
    const link=screen.getByRole('link',{name:'我的申诉'});
    expect(link).toHaveAttribute('href','/appeals');
    fireEvent.click(link);
    expect(await screen.findByRole('alert')).toHaveTextContent('请先保存当前编辑');
    expect(guard).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading',{name:'消息列表'})).toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'消息中心'})).not.toBeInTheDocument();
  } finally {unregister();}
});
it('空消息列表不显示分页，全部已读不可用',async()=>{
  vi.mocked(appealsApi.notifications).mockResolvedValue({items:[],unread:0,total:0,page:1});
  open(<MessageCenter/>,'/messages');await screen.findByText('暂无消息');
  expect(screen.queryByRole('button',{name:'上一页'})).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'下一页'})).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'全部已读'})).toBeDisabled();
});
it('多页消息可以翻页，切换未读筛选后回到第一页并按未读数分页',async()=>{
  const item={id:'n1',appealId:'appeal',title:'申诉进度已更新',readAt:null,createdAt:'2026-11-23T01:00:00Z'};
  vi.mocked(appealsApi.notifications).mockImplementation(async(page=1)=>({
    items:[page===1?item:{...item,id:'n2',title:'第二页通知'}],unread:1,total:21,page,
  }));
  open(<MessageCenter/>,'/messages');await screen.findByRole('button',{name:/申诉进度已更新/});
  expect(screen.getByRole('button',{name:'上一页'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'下一页'}));
  await screen.findByRole('button',{name:/第二页通知/});
  expect(screen.getByRole('button',{name:'下一页'})).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox',{name:'消息筛选'}),{target:{value:'unread'}});
  await screen.findByRole('button',{name:/申诉进度已更新/});
  expect(appealsApi.notifications).toHaveBeenLastCalledWith(1,'unread');
  expect(screen.queryByRole('button',{name:'下一页'})).not.toBeInTheDocument();
});
it('小铃铛消息保留全部消息入口，不重复展示我的申诉',async()=>{
  open(<NotificationInbox compact/>,'/messages');
  await screen.findByRole('button',{name:/申诉进度已更新/});
  expect(screen.getByRole('link',{name:'全部消息'})).toHaveAttribute('href','/messages');
  expect(screen.queryByRole('link',{name:'我的申诉'})).not.toBeInTheDocument();
});
it('用户详情没有内部处理入口，跨企业后不展示原素材和恢复链接',async()=>{
  vi.mocked(appealsApi.get).mockResolvedValue({...detail,canAccessTask:false,taskLink:null});
  open(<AppealDetailPage/>);await screen.findByText('正在核对算力流水');
  expect(screen.queryByText('内部排查备注')).not.toBeInTheDocument();expect(screen.queryByRole('link',{name:'查看任务与继续生成'})).not.toBeInTheDocument();expect(screen.queryByText('补充截图')).not.toBeInTheDocument();
});
it('待确认工单可确认解决，操作附带版本和幂等键',async()=>{
  vi.mocked(appealsApi.get).mockResolvedValue({...detail,status:'awaiting-confirmation'});
  open(<AppealDetailPage/>);await screen.findByText('正在核对算力流水');
  fireEvent.change(screen.getByLabelText('操作'),{target:{value:'confirm'}});fireEvent.change(screen.getByLabelText('处理说明'),{target:{value:'我已确认问题处理完成'}});fireEvent.click(screen.getByRole('button',{name:'提交'}));
  await waitFor(()=>expect(appealsApi.event).toHaveBeenCalledWith('appeal',false,expect.objectContaining({action:'confirm',version:2,requestKey:expect.any(String)})));
});
it('管理员内部备注独立操作，不混入公开回复',async()=>{
  open(<AppealDetailPage admin/>);await screen.findByText('正在核对算力流水');
  fireEvent.change(screen.getByLabelText('操作'),{target:{value:'internal'}});fireEvent.change(screen.getByLabelText('内部备注'),{target:{value:'内部诊断，不向用户发送'}});fireEvent.click(screen.getByRole('button',{name:'提交'}));
  await waitFor(()=>expect(appealsApi.event).toHaveBeenCalledWith('appeal',true,expect.objectContaining({action:'internal'})));
});
it('没有独立计费权限的管理员不展示费用登记表单',async()=>{
  open(<AppealDetailPage admin/>);await screen.findByText('正在核对算力流水');
  expect(screen.queryByRole('heading',{name:'人工费用登记'})).not.toBeInTheDocument();
});
it('计费管理员可以看到费用登记但不会自动提交',async()=>{
  vi.mocked(appealsApi.get).mockResolvedValue({...detail,canManageFinance:true});
  open(<AppealDetailPage admin/>);await screen.findByRole('heading',{name:'人工费用登记'});
  expect(appealsApi.usage).not.toHaveBeenCalled();expect(appealsApi.adjustment).not.toHaveBeenCalled();
});
it('我的申诉列表支持状态筛选并保留独立详情地址',async()=>{
  vi.mocked(appealsApi.list).mockResolvedValue({items:[detail],total:1,page:1});open(<AppealsPage/>,'/test');
  expect(await screen.findByRole('link',{name:'查看详情'})).toHaveAttribute('href','/appeals/appeal');
  fireEvent.change(screen.getByLabelText('状态'),{target:{value:'processing'}});await waitFor(()=>expect(appealsApi.list).toHaveBeenLastCalledWith(false,expect.objectContaining({status:'processing'})));
});


it('我的申诉去掉重复标题，空状态横跨表格并保留消息中心入口',async()=>{
  open(<AppealsPage/>,'/test');
  expect(await screen.findByRole('cell',{name:'暂无申诉'})).toHaveAttribute('colspan','5');
  expect(screen.queryByRole('heading',{name:'我的申诉'})).not.toBeInTheDocument();
  expect(screen.getByRole('link',{name:'消息中心'})).toHaveAttribute('href','/messages');
});
it('管理员申诉列表去掉重复标题，空状态横跨表格并保留异常记录和筛选',async()=>{
  open(<AppealsPage admin/>,'/test');
  expect(await screen.findByRole('cell',{name:'暂无申诉'})).toHaveAttribute('colspan','5');
  expect(screen.queryByRole('heading',{name:'异常申诉'})).not.toBeInTheDocument();
  expect(screen.getByText('自动发现的异常记录（0）')).toBeInTheDocument();
  expect(screen.getByRole('link',{name:'消息中心'})).toHaveAttribute('href','/messages');
  fireEvent.change(screen.getByLabelText('错误码'),{target:{value:'PAYMENT_FAILED'}});
  await waitFor(()=>expect(appealsApi.list).toHaveBeenLastCalledWith(true,expect.objectContaining({errorCode:'PAYMENT_FAILED'})));
});
