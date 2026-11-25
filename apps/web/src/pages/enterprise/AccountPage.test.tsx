import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountPage } from './AccountPage';
import { ForgotPasswordPage } from '../auth/ForgotPasswordPage';
import { authRequest } from '../../services/enterprise-api';

const auth = vi.hoisted(() => ({session:{id:'user-1',displayName:'Original',email:'current@example.test',workspaceId:null,role:'brand_operator'},updateProfile:vi.fn(),logout:vi.fn()}));
vi.mock('../../features/auth/auth-session', () => ({useAuthSession:() => auth}));
vi.mock('../../services/enterprise-api', () => ({authRequest:vi.fn(),enterpriseRequest:vi.fn()}));
const profile = {id:'user-1',displayName:'Original',email:'current@example.test',phone:null,passwordMinLength:14};
function show(page=<AccountPage/>) {
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  return render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>);
}
const originalShowModal=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
const originalClose=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close');
beforeAll(()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open');}});
});
afterAll(()=>{
  if(originalShowModal)Object.defineProperty(HTMLDialogElement.prototype,'showModal',originalShowModal);else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');
  if(originalClose)Object.defineProperty(HTMLDialogElement.prototype,'close',originalClose);else Reflect.deleteProperty(HTMLDialogElement.prototype,'close');
});
async function edit(name:string){await screen.findByText('Original');fireEvent.click(screen.getByRole('button',{name}));return within(screen.getByRole('dialog'));}
describe('account information', () => {
  beforeEach(() => {
    vi.clearAllMocks();auth.logout.mockResolvedValue(undefined);
    let currentProfile: Omit<typeof profile,'phone'> & {phone:string|null}={...profile};
    vi.mocked(authRequest).mockImplementation(async (path,body) => {
      if(path==='account') { if(body)currentProfile={...currentProfile,...body as object};return currentProfile; }
      if(path.endsWith('/email-code')) return {retryAfterSeconds:60};
      if(path==='email') return {profile:{...profile,email:'new@example.test'},securityNoticeSent:true};
      return {changed:true};
    });
  });
  it('displays a read-only overview and only opens fields after selecting an edit action',async()=>{
    show();await screen.findByText('Original');
    expect(screen.getByText('current@example.test')).toBeInTheDocument();
    expect(screen.getByText('未绑定')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'修改联系电话'}));
    const dialog=screen.getByRole('dialog',{name:'修改联系电话'});
    expect(within(dialog).getByLabelText('联系电话')).toHaveValue('');
    expect(within(dialog).queryByLabelText('昵称')).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('联系电话'),{target:{value:'13800138000'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'关闭'}));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Original')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'修改昵称'}));
    expect(screen.getByRole('dialog',{name:'修改昵称'})).toBeInTheDocument();
    expect(screen.getByLabelText('昵称')).toHaveValue('Original');
    expect(screen.queryByLabelText('联系电话')).not.toBeInTheDocument();
    expect(authRequest).not.toHaveBeenCalledWith('account',expect.any(Object),'PUT');
  });
  it('preserves verification code cooldown when navigating between password steps',async()=>{
    show();const form=await edit('修改密码');
    expect(form.getByRole('button',{name:'下一步'})).toBeDisabled();
    fireEvent.click(form.getByRole('button',{name:'发送验证码'}));
    await form.findByRole('button',{name:'60 秒后重发'});
    fireEvent.change(form.getByLabelText('邮箱验证码'),{target:{value:'123456'}});
    fireEvent.click(form.getByRole('button',{name:'下一步'}));
    fireEvent.click(form.getByRole('button',{name:'上一步'}));
    expect(form.getByLabelText('邮箱验证码')).toHaveValue('123456');
    expect(form.getByRole('button',{name:/秒后重发/})).toBeDisabled();
    expect(authRequest).not.toHaveBeenCalledWith('password',expect.anything(),'PUT');
  });
  it('keeps a failed save in the dialog and allows retry',async()=>{
    show();const form=await edit('修改昵称');
    vi.mocked(authRequest).mockRejectedValueOnce(new Error('保存暂时失败'));
    fireEvent.change(form.getByLabelText('昵称'),{target:{value:'重试昵称'}});
    fireEvent.click(form.getByRole('button',{name:'保存昵称'}));
    expect(await form.findByRole('alert')).toHaveTextContent('保存暂时失败');
    expect(form.getByLabelText('昵称')).toHaveValue('重试昵称');
    fireEvent.click(form.getByRole('button',{name:'保存昵称'}));
    await screen.findByText('昵称已更新');
    expect(screen.getByText('重试昵称')).toBeInTheDocument();
  });
  it('updates nickname and phone independently',async () => {
    show();
    fireEvent.click(await screen.findByRole('button',{name:'修改昵称'}));
    fireEvent.change(screen.getByLabelText('昵称'),{target:{value:'New nickname'}});
    expect(screen.queryByLabelText('联系电话')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'保存昵称'}));
    await screen.findByText('昵称已更新');
    expect(authRequest).toHaveBeenCalledWith('account',{displayName:'New nickname'},'PUT');
    expect(auth.updateProfile).toHaveBeenCalledWith(expect.objectContaining({displayName:'New nickname',phone:null}));

    fireEvent.click(screen.getByRole('button',{name:'修改联系电话'}));
    expect(screen.getByRole('dialog',{name:'修改联系电话'})).toBeInTheDocument();
    expect(screen.queryByLabelText('昵称')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('联系电话'),{target:{value:'+86 13800138000'}});
    fireEvent.click(screen.getByRole('button',{name:'保存联系电话'}));
    await screen.findByText('联系电话已更新');
    expect(authRequest).toHaveBeenCalledWith('account',{phone:'+86 13800138000'},'PUT');
    expect(auth.updateProfile).toHaveBeenLastCalledWith(expect.objectContaining({displayName:'New nickname',phone:'+86 13800138000'}));
  });
  it('sends a new-mailbox code, enforces cooldown, and updates the session after binding',async () => {
    show();const form=await edit('更换邮箱');
    fireEvent.change(form.getByLabelText('新邮箱'),{target:{value:'new@example.test'}});
    fireEvent.change(form.getByLabelText('当前密码'),{target:{value:'Original-password-123'}});
    fireEvent.click(form.getByRole('button',{name:'下一步'}));
    fireEvent.click(form.getByRole('button',{name:'发送验证码'}));
    expect(await form.findByRole('button',{name:'60 秒后重发'})).toBeDisabled();
    expect(authRequest).toHaveBeenCalledWith('email/email-code',{email:'new@example.test'});
    fireEvent.change(form.getByLabelText('邮箱验证码'),{target:{value:'123456'}});
    fireEvent.click(form.getByRole('button',{name:'验证并更换邮箱'}));
    await waitFor(() => expect(auth.updateProfile).toHaveBeenCalledWith(expect.objectContaining({email:'new@example.test'})));
    expect(authRequest).toHaveBeenCalledWith('email',{email:'new@example.test',verificationCode:'123456',currentPassword:'Original-password-123'},'PUT');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('new@example.test')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'修改密码'}));
    expect(within(screen.getByRole('dialog')).getByText('new@example.test')).toBeInTheDocument();
  });
  it('verifies the bound mailbox, checks password confirmation, and respects server policy',async () => {
    show();const form=await edit('修改密码');
    expect(form.queryByLabelText('新密码')).not.toBeInTheDocument();
    fireEvent.click(form.getByRole('button',{name:'发送验证码'}));
    await waitFor(() => expect(authRequest).toHaveBeenCalledWith('password/email-code',{}));
    fireEvent.change(form.getByLabelText('邮箱验证码'),{target:{value:'123456'}});
    fireEvent.click(form.getByRole('button',{name:'下一步'}));
    expect(form.getByLabelText('新密码')).toHaveAttribute('minlength','14');
    fireEvent.change(form.getByLabelText('新密码'),{target:{value:'New-password-12345'}});
    fireEvent.change(form.getByLabelText('确认新密码'),{target:{value:'Different-password'}});
    fireEvent.submit(form.getByRole('button',{name:'验证并更新密码'}).closest('form')!);
    expect(form.getByRole('alert')).toHaveTextContent('两次输入的密码不一致');
    expect(authRequest).not.toHaveBeenCalledWith('password',expect.anything(),'PUT');
    fireEvent.change(form.getByLabelText('确认新密码'),{target:{value:'New-password-12345'}});
    fireEvent.submit(form.getByRole('button',{name:'验证并更新密码'}).closest('form')!);
    await screen.findByText('密码已更新，其他设备已退出登录');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(authRequest).toHaveBeenCalledWith('password',{verificationCode:'123456',newPassword:'New-password-12345'},'PUT');
  });
  it('offers retry on profile loading failure',async () => {
    vi.mocked(authRequest).mockRejectedValueOnce(new Error('暂时不可用'));show();
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时不可用');
    fireEvent.click(screen.getByRole('button',{name:'重新加载'}));
    expect(await screen.findByText('Original')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
  it('recovers a password with an anonymous-safe send response and returns to login',async () => {
    show(<ForgotPasswordPage/>);
    fireEvent.change(screen.getByLabelText('绑定邮箱'),{target:{value:'current@example.test'}});
    fireEvent.click(screen.getByRole('button',{name:'发送验证码'}));
    expect(await screen.findByRole('status')).toHaveTextContent('若该邮箱已注册');
    expect(authRequest).toHaveBeenCalledWith('forgot-password/email-code',{email:'current@example.test'});
    fireEvent.change(screen.getByLabelText('邮箱验证码'),{target:{value:'123456'}});
    fireEvent.change(screen.getByLabelText('新密码'),{target:{value:'Recovered-password-123'}});
    fireEvent.change(screen.getByLabelText('确认新密码'),{target:{value:'Recovered-password-123'}});
    fireEvent.click(screen.getByRole('button',{name:'验证并重置密码'}));
    await screen.findByRole('heading',{name:'密码已重置'});
    expect(authRequest).toHaveBeenCalledWith('forgot-password',{email:'current@example.test',verificationCode:'123456',newPassword:'Recovered-password-123'});
    expect(auth.logout).toHaveBeenCalled();
  });
});
