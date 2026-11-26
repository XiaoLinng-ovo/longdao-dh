import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterpriseRequest } from '../../services/enterprise-api';
import { AccountGovernance } from './AccountGovernance';

vi.mock('../../services/enterprise-api',()=>({enterpriseRequest:vi.fn()}));
const progress={id:'closure-1',status:'closed',revision:1,cleanup:'complete',manual:{pending:3,total:3},notifications:[{state:'unknown',count:1}]};
const unknown={id:'notice-1',kind:'notification',last_error:'ACCOUNT_NOTIFICATION_UNKNOWN',revision:4,notificationState:'unknown',messageId:'<account-notice-1@notifications.longdao.invalid>',canResend:true};
const review={id:'review-1',userId:'user-1',scope:'backups',revision:2};
function show(data:unknown){
  vi.mocked(enterpriseRequest).mockImplementation(async(path)=>path==='platform/account-governance'?data:{resolved:true});
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  return render(<QueryClientProvider client={client}><AccountGovernance/></QueryClientProvider>);
}
beforeAll(()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open');}});
});
beforeEach(()=>vi.clearAllMocks());
describe('account governance independent processing',()=>{
  it('shows separate progress and requires an evidence decision instead of retrying unknown mail',async()=>{
    show({cases:[],jobs:[unknown],reviews:[review],closures:[progress]});
    await screen.findByText('账号已关闭');expect(screen.getByText('在线自动清理完成')).toBeInTheDocument();expect(screen.getByText('3 项待核验')).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'重试后台处理'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'核验通知结果'}));
    const dialog=within(screen.getByRole('dialog',{name:'核验通知结果'}));
    const rule=new RegExp('^(?:'+dialog.getByLabelText('核验工单编号').getAttribute('pattern')+')$','v');
    expect(rule.test('SMTP/42')).toBe(true);expect(rule.test('email@example.test')).toBe(false);
    expect(dialog.getByRole('button',{name:'保存核验结果'})).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('核验工单编号'),{target:{value:'SMTP/42'}});
    fireEvent.change(dialog.getByLabelText('邮件服务核验结果'),{target:{value:'not_submitted'}});
    fireEvent.click(dialog.getByRole('button',{name:'保存核验结果'}));
    await waitFor(()=>expect(enterpriseRequest).toHaveBeenCalledWith('platform/account-lifecycle-jobs/notice-1/reconcile',{revision:4,decision:'not_submitted',evidenceRef:'SMTP/42'}));
    expect(vi.mocked(enterpriseRequest).mock.calls.some(([path])=>path.endsWith('/retry'))).toBe(false);
  });
  it('records retained manual scope rather than declaring it deleted',async()=>{
    show({cases:[],jobs:[],reviews:[review],closures:[progress]});
    fireEvent.click(await screen.findByRole('button',{name:'登记资料核验'}));
    fireEvent.change(screen.getByLabelText('核验工单编号'),{target:{value:'OPS/99'}});
    fireEvent.click(screen.getByRole('button',{name:'保存核验结果'}));
    await waitFor(()=>expect(enterpriseRequest).toHaveBeenCalledWith('platform/account-cleanup-reviews/review-1/resolve',{revision:2,outcome:'retained',evidenceRef:'OPS/99'}));
  });
  it('keeps inline failure and toast when a stale revision is rejected',async()=>{
    show({cases:[],jobs:[{...unknown,notificationState:'failed'}],reviews:[],closures:[]});
    const button=await screen.findByRole('button',{name:'重试后台处理'});
    vi.mocked(enterpriseRequest).mockRejectedValueOnce(Error('状态已更新，请刷新'));
    fireEvent.click(button);
    await waitFor(()=>expect(screen.getAllByText('状态已更新，请刷新')).toHaveLength(2));
    expect(enterpriseRequest).toHaveBeenCalledWith('platform/account-lifecycle-jobs/notice-1/retry',{revision:4});
  });
  it('does not expose resend actions for submitting or expired mail',async()=>{
    show({cases:[],jobs:[{...unknown,notificationState:'submitting'},{...unknown,id:'expired',notificationState:'expired',canResend:false}],reviews:[],closures:[]});
    await screen.findByText('等待提交结果');expect(screen.getByText('不可重发')).toBeInTheDocument();expect(screen.queryByRole('button',{name:'重试后台处理'})).not.toBeInTheDocument();
  });
});
