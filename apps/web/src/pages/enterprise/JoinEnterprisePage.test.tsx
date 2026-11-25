import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JoinEnterprisePage } from './JoinEnterprisePage';
import { authRequest, type InvitationPreview } from '../../services/enterprise-api';

vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({status:'anonymous',session:null})}));
vi.mock('../../services/enterprise-api',async original=>({...await original<typeof import('../../services/enterprise-api')>(),authRequest:vi.fn()}));
const request=vi.mocked(authRequest),code='a'.repeat(43);
const valid:InvitationPreview={enterpriseName:'受邀企业',email:'member@example.test',role:'brand_operator',expiresAt:'2026-12-01T00:00:00Z',status:'pending',accountMode:'new',sessionEmail:null,sessionMatches:false,alreadyMember:false,accountConflict:false,platformAccount:false};
function show(data:Partial<InvitationPreview>={}) {
  request.mockResolvedValue({...valid,...data});
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  return render(<QueryClientProvider client={client}><JoinEnterprisePage/></QueryClientProvider>);
}
beforeEach(()=>{vi.clearAllMocks();window.history.replaceState(null,'','/join-enterprise#code='+code);});
describe('join enterprise',()=>{
  it('requires account login for an unbound invitation, not registration or email verification',async()=>{
    show({email:null,accountMode:'authenticated'});
    expect(await screen.findByLabelText('登录邮箱')).toBeInTheDocument();
    expect(screen.getByLabelText('登录密码')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'登录并查看邀请'})).toBeInTheDocument();
    expect(screen.queryByLabelText('确认密码')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'接受邀请并加入企业'})).not.toBeInTheDocument();
  });
  it('accepts an unbound invitation as the authenticated account without a password form',async()=>{
    show({email:null,accountMode:'authenticated',sessionEmail:'signed-in@example.test',sessionMatches:true});
    expect(await screen.findByText('以 signed-in@example.test 接受邀请')).toBeInTheDocument();
    expect(screen.queryByLabelText('登录密码')).not.toBeInTheDocument();
    request.mockRejectedValueOnce(new Error('测试终止'));
    fireEvent.click(screen.getByRole('button',{name:'接受邀请并加入企业'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith('enterprise/accept',{code}));
    expect(await screen.findByText('测试终止')).toBeInTheDocument();
  });
  it('opens invitation input directly with the join entry selected',()=>{
    window.history.replaceState(null,'','/join-enterprise');show();
    const entries=screen.getByRole('navigation',{name:'账号入口'});
    expect(within(entries).getByRole('link',{name:'加入企业'})).toHaveAttribute('aria-current','page');
    expect(within(entries).getByRole('link',{name:'登录账号'})).toHaveAttribute('href','/');
    expect(screen.getByLabelText('邀请链接或邀请码')).toHaveValue('');
    expect(screen.getByRole('button',{name:'验证邀请'})).toBeEnabled();
    expect(screen.queryByLabelText('原登录密码')).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });
  it('automatically verifies invitation links and displays their status',async()=>{
    show();
    const details=await screen.findByRole('region',{name:'邀请信息'});
    expect(within(details).getByRole('heading',{name:'受邀企业'})).toBeInTheDocument();
    expect(within(details).getByText('member@example.test')).toBeInTheDocument();
    expect(within(details).getByText('邀请状态')).toBeInTheDocument();
    expect(within(details).getByText('待接受')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('enterprise/preview',{code});
  });
  it('accepts pasted links or raw codes without an existing hash',async()=>{
    window.history.replaceState(null,'','/join-enterprise');show();
    expect(request).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('邀请链接或邀请码'),{target:{value:'https://app.example.test/join-enterprise#code='+code+'&email=forged@example.test'}});
    fireEvent.click(screen.getByRole('button',{name:'验证邀请'}));
    expect(await screen.findByRole('heading',{name:'受邀企业'})).toBeInTheDocument();
    expect(screen.getByText('member@example.test')).toBeInTheDocument();
    expect(screen.queryByText('forged@example.test')).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('enterprise/preview',{code});
  });
  it('requires matching new passwords and does not submit confirmation to the API',async()=>{
    show();await screen.findByLabelText('姓名');
    fireEvent.change(screen.getByLabelText('姓名'),{target:{value:'员工'}});
    fireEvent.change(screen.getByLabelText('邮箱验证码'),{target:{value:'123456'}});
    fireEvent.change(screen.getByLabelText('设置密码（至少 12 位）'),{target:{value:'Long-password-123'}});
    fireEvent.change(screen.getByLabelText('确认密码'),{target:{value:'Different-password'}});
    fireEvent.click(screen.getByRole('button',{name:'创建账号并加入企业'}));
    expect(await screen.findByText('两次密码不一致')).toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith('enterprise/accept',expect.anything());
  });
  it('uses an existing original password without a new-password length rule or confirmation',async()=>{
    show({accountMode:'existing'});const password=await screen.findByLabelText('原登录密码');
    expect(password).toHaveAttribute('minlength','1');expect(password).toHaveAttribute('autocomplete','current-password');
    expect(screen.queryByLabelText('确认密码')).not.toBeInTheDocument();expect(screen.queryByLabelText('姓名')).not.toBeInTheDocument();
    request.mockRejectedValueOnce(new Error('测试终止'));fireEvent.change(password,{target:{value:'old12345'}});
    fireEvent.click(screen.getByRole('button',{name:'接受邀请并加入企业'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith('enterprise/accept',{code,password:'old12345'}));
    expect(await screen.findByText('测试终止')).toBeInTheDocument();
  });
  it.each(['expired','revoked','accepted','suspended'] as const)('does not display credentials for %s invitations',async status=>{
    show({status});await screen.findByRole('alert');
    expect(screen.queryByLabelText('设置密码（至少 12 位）')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'创建账号并加入企业'})).not.toBeInTheDocument();
  });
  it('blocks a wrong logged-in account and offers explicit logout',async()=>{
    show({sessionEmail:'another@example.test'});await screen.findByRole('button',{name:'退出并切换账号'});
    expect(screen.queryByLabelText('设置密码（至少 12 位）')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'接受邀请并加入企业'})).not.toBeInTheDocument();
  });
  it('lets an authenticated matching account confirm without password',async()=>{
    show({accountMode:'existing',sessionEmail:valid.email,sessionMatches:true});
    const submit=await screen.findByRole('button',{name:'接受邀请并加入企业'});
    expect(screen.queryByLabelText('原登录密码')).not.toBeInTheDocument();
    request.mockRejectedValueOnce(new Error('测试终止'));fireEvent.click(submit);
    await waitFor(()=>expect(request).toHaveBeenCalledWith('enterprise/accept',{code}));
  });
  it('sends existing members directly to the enterprise',async()=>{
    show({alreadyMember:true,status:'accepted'});expect(await screen.findByRole('link',{name:'进入企业'})).toHaveAttribute('href','/');
    expect(screen.queryByLabelText('原登录密码')).not.toBeInTheDocument();
  });
  it('requires explicit confirmation before transferring an existing account',async()=>{
    show({accountMode:'existing',accountConflict:true});
    const password=await screen.findByLabelText('原登录密码');
    expect(screen.getByText(/此账号已加入其他企业/)).toHaveTextContent('不会迁移或删除');
    expect(screen.getByText(/如果原企业只有你一名成员/)).toHaveTextContent('自动解散并停用原企业');
    expect(screen.getByText(/如果原企业还有其他成员/)).toHaveTextContent('管理交接');
    expect(screen.getByRole('checkbox',{name:/我确认退出原企业/})).toHaveAccessibleName(/同意按上述规则停用仅有我一人的原企业/);
    expect(screen.getByRole('button',{name:'退出原企业并加入新企业'})).toBeDisabled();
    fireEvent.change(password,{target:{value:'old12345'}});
    fireEvent.click(screen.getByRole('checkbox',{name:/我确认退出原企业/}));
    request.mockRejectedValueOnce(new Error('测试终止'));
    fireEvent.click(screen.getByRole('button',{name:'退出原企业并加入新企业'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith('enterprise/accept',{code,password:'old12345',confirmTransfer:true}));
  });
  it('lets a matching signed-in account transfer without entering a password',async()=>{
    show({accountMode:'existing',accountConflict:true,sessionEmail:valid.email,sessionMatches:true});
    const submit=await screen.findByRole('button',{name:'退出原企业并加入新企业'});
    expect(screen.queryByLabelText('原登录密码')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox',{name:/我确认退出原企业/}));
    request.mockRejectedValueOnce(new Error('测试终止'));fireEvent.click(submit);
    await waitFor(()=>expect(request).toHaveBeenCalledWith('enterprise/accept',{code,confirmTransfer:true}));
  });
  it('does not allow platform administrators to transfer into an enterprise',async()=>{
    show({accountMode:'existing',platformAccount:true});
    expect(await screen.findByRole('alert')).toHaveTextContent('平台管理员账号不能加入企业');
    expect(screen.queryByLabelText('原登录密码')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
  it('shows a preflight error with no password fields',async()=>{
    request.mockRejectedValue(new Error('邀请码无效'));
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><JoinEnterprisePage/></QueryClientProvider>);
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('姓名')).not.toBeInTheDocument();
  });
});
