import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authRequest } from '../../services/enterprise-api';
import { AccountClosureResult, CloseAccountButton } from './CloseAccountButton';

vi.mock('../../services/enterprise-api',async importOriginal=>({...await importOriginal<object>(),authRequest:vi.fn()}));
const progress={id:'closure-1',status:'closed',revision:1,cleanup:'complete',manual:{pending:3,total:3},notifications:[{state:'unknown',count:1}]};
beforeAll(()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open');}});
});
beforeEach(()=>{vi.clearAllMocks();sessionStorage.clear();});
afterEach(()=>vi.useRealTimers());
describe('closure result and uncertain request',()=>{
  it('queries a saved receipt without requiring a live session and displays distinct states',async()=>{
    sessionStorage.setItem('longdao.account-closure',JSON.stringify({commandKey:'command',resultToken:'secret'}));vi.mocked(authRequest).mockResolvedValue(progress);
    render(<AccountClosureResult/>);fireEvent.click(screen.getByRole('button',{name:'查询处理状态'}));
    await screen.findByText('在线自动清理完成');expect(screen.getByText('账号已关闭')).toBeInTheDocument();expect(screen.getByText('3 项待核验')).toBeInTheDocument();expect(screen.getByText('提交结果待核验 1 项')).toBeInTheDocument();
    expect(authRequest).toHaveBeenCalledWith('account/closure-result',{commandKey:'command',resultToken:'secret'});
    expect(screen.getByText(/备份不代表已全部删除/)).toBeInTheDocument();
  });
  it('fails locally with inline and transient feedback when the receipt is missing',async()=>{
    render(<AccountClosureResult/>);fireEvent.click(screen.getByRole('button',{name:'查询处理状态'}));
    await waitFor(()=>expect(screen.getAllByText('当前设备没有注销申请凭据，请联系平台管理员查询')).toHaveLength(2));expect(authRequest).not.toHaveBeenCalled();
  });
  it('expires failure toast after 3.5 seconds but keeps the inline error',async()=>{
    vi.useFakeTimers();render(<AccountClosureResult/>);fireEvent.click(screen.getByRole('button',{name:'查询处理状态'}));
    await act(async()=>{});expect(screen.getAllByRole('alert')).toHaveLength(2);
    await act(async()=>vi.advanceTimersByTime(3501));expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
  it('does not resubmit when a previously saved request cannot be queried',async()=>{
    sessionStorage.setItem('longdao.account-closure',JSON.stringify({commandKey:'old-command',resultToken:'old-secret'}));
    vi.mocked(authRequest).mockImplementation(async path=>{if(path==='account/closure-result')throw Error('网络中断');return{};});
    render(<CloseAccountButton email="fixture@example.test" initialPassword="Password-test" externalPreview={{enabled:true,canClose:true,blockers:[],tasks:{queued:0,running:0}}}/>);
    fireEvent.click(screen.getByRole('button',{name:'注销账号'}));
    fireEvent.change(await screen.findByLabelText('注销验证码'),{target:{value:'123456'}});
    fireEvent.change(screen.getByLabelText('输入“注销账号”确认'),{target:{value:'注销账号'}});
    fireEvent.click(screen.getByRole('checkbox',{name:'我确认已了解注销影响'}));fireEvent.click(screen.getByRole('button',{name:'确认注销账号'}));
    await screen.findByRole('link',{name:'查询申请结果'});
    expect(vi.mocked(authRequest).mock.calls.map(([path])=>path)).toEqual(['account/closure-result']);
    expect(JSON.parse(sessionStorage.getItem('longdao.account-closure')!).commandKey).toBe('old-command');
  });
});
