import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { EnterprisePage } from './EnterprisePage';
import { enterpriseRequest } from '../../services/enterprise-api';
import { referenceQualitySettingsApi } from '../../services/reference-quality-settings-api';
import { setRequestIdentity } from '../../services/request-identity';

vi.mock('../../features/auth/auth-session',()=>{
  const session={id:'admin',workspaceId:'workspace',role:'tenant_admin'};
  return {useAuthSession:()=>({session}),useOptionalAuthSession:()=>({session})};
});
vi.mock('../../services/enterprise-api',async original=>({...await original<typeof import('../../services/enterprise-api')>(),enterpriseRequest:vi.fn()}));
vi.mock('../../services/reference-quality-settings-api',()=>({referenceQualitySettingsApi:{nativeVideo:vi.fn()}}));
beforeEach(()=>{
  vi.resetAllMocks();setRequestIdentity(undefined);
  vi.mocked(referenceQualitySettingsApi.nativeVideo).mockResolvedValue({version:1,generatedAt:new Date().toISOString(),workspaceId:'workspace',status:'not-configured',enabled:false,revision:0,validUntil:null,
    protocol:'dashscope-video-url-v1',evidenceRecorded:false,evidenceAuthenticityVerified:false,continuousMotionVerified:false,automaticEnrollment:false,writeAvailable:false,
    limits:{proxyFps:8,sampleFps:2,maxClipSeconds:60,maxClipBytes:8388608}});
});

function renderEnterprise(path = '/enterprise') {
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const view=render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><EnterprisePage/><LocationProbe/></MemoryRouter></QueryClientProvider>);
  return {client,view};
}

function LocationProbe() {
  const { search }=useLocation(),navigate=useNavigate();
  return <><output data-testid="enterprise-search">{search}</output><button onClick={()=>navigate(-1)}>返回上一页</button></>;
}

it('creates without email and restores pending invitation after remount',async()=>{
  const invitation={id:'invite',email:null,role:'brand_operator',code:'a'.repeat(43),expiresAt:new Date(Date.now()+72*3600000).toISOString()};
  let created=false;
  vi.mocked(enterpriseRequest).mockImplementation(async(path,body)=>{
    if(path==='enterprise')return {id:'enterprise',name:'测试企业'};
    if(path==='enterprise/members')return {items:[],invitations:created?[invitation]:[]};
    if(path==='enterprise/invitations'){expect(body).toEqual({role:'brand_operator'});created=true;return invitation;}
    throw new Error('Unexpected request: '+path);
  });
  const first=renderEnterprise();
  const email=await screen.findByLabelText('员工邮箱（选填）');expect(email).not.toBeRequired();
  fireEvent.click(screen.getByRole('button',{name:'创建邀请'}));
  expect(await screen.findByLabelText('企业邀请码')).toHaveValue(invitation.code);
  first.view.unmount();first.client.clear();
  const second=renderEnterprise();expect(await screen.findByLabelText('企业邀请码')).toHaveValue(invitation.code);
  expect(screen.getByText('不限邮箱')).toBeInTheDocument();
  second.view.unmount();second.client.clear();
});

it('shows members, AI and enterprise settings without requesting enterprise usage',async()=>{
  vi.mocked(enterpriseRequest).mockImplementation(async path=>{
    if(path==='enterprise')return {id:'enterprise',name:'测试企业'};
    if(path==='enterprise/members')return {items:[],invitations:[]};
    if(path==='enterprise/ai')return {baseUrl:'https://ai.longdaoec.com',enabled:false,revision:0,catalog:[],configs:[],capabilities:[]};
    throw new Error('Unexpected request: '+path);
  });
  const {client,view}=renderEnterprise();
  await screen.findByRole('heading',{name:'测试企业'});
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  expect(screen.getByRole('tab',{name:'企业设置'})).toBeInTheDocument();
  expect(screen.queryByRole('tab',{name:'用量与审计'})).not.toBeInTheDocument();
  expect(referenceQualitySettingsApi.nativeVideo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab',{name:'AI 配置'}));
  await screen.findByRole('button',{name:'新增配置'});
  const diagnostics=await screen.findByRole('region',{name:'当前工作空间视频语义诊断'});
  expect(await screen.findByText('未配置')).toBeInTheDocument();
  expect(diagnostics.querySelectorAll('button')).toHaveLength(1);expect(diagnostics.querySelectorAll('input')).toHaveLength(0);
  expect(referenceQualitySettingsApi.nativeVideo).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('tab',{name:'成员管理'}));
  expect(screen.queryByRole('region',{name:'当前工作空间视频语义诊断'})).not.toBeInTheDocument();
  expect(vi.mocked(enterpriseRequest).mock.calls.some(([path])=>path==='enterprise/usage')).toBe(false);
  view.unmount();client.clear();
});

it('opens AI configuration from a direct link and follows browser history when switching tabs',async()=>{
  vi.mocked(enterpriseRequest).mockImplementation(async path=>{
    if(path==='enterprise')return {id:'enterprise',name:'测试企业'};
    if(path==='enterprise/members')return {items:[],invitations:[]};
    if(path==='enterprise/ai')return {baseUrl:'',enabled:false,revision:0,catalog:[],configs:[],capabilities:[]};
    throw new Error('Unexpected request: '+path);
  });
  const {client,view}=renderEnterprise('/enterprise?tab=ai');
  expect(screen.getByRole('tab',{name:'AI 配置'})).toHaveAttribute('aria-selected','true');
  await screen.findByRole('button',{name:'新增配置'});
  expect(enterpriseRequest).not.toHaveBeenCalledWith('enterprise/members');
  fireEvent.click(screen.getByRole('tab',{name:'企业设置'}));
  expect(screen.getByTestId('enterprise-search')).toHaveTextContent('?tab=settings');
  fireEvent.click(screen.getByRole('button',{name:'返回上一页'}));
  expect(await screen.findByRole('tab',{name:'AI 配置',selected:true})).toBeInTheDocument();
  view.unmount();client.clear();
});

it('shows settings member-load failures and refreshes both metadata and members',async()=>{
  let recover=false;
  vi.mocked(enterpriseRequest).mockImplementation(async path=>{
    if(path==='enterprise')return {id:'enterprise',name:'测试企业',isBillingOwner:true};
    if(path==='enterprise/members'){if(!recover)throw new Error('成员暂时无法加载');return {items:[],invitations:[]};}
    throw new Error('Unexpected request: '+path);
  });
  const {client,view}=renderEnterprise();
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('tab',{name:'企业设置'}));
  expect(screen.getByRole('alert')).toHaveTextContent('成员暂时无法加载');
  recover=true;
  fireEvent.click(screen.getByRole('button',{name:'刷新'}));
  await screen.findByRole('heading',{name:'管理交接'});
  expect(vi.mocked(enterpriseRequest).mock.calls.filter(([path])=>path==='enterprise')).toHaveLength(2);
  expect(vi.mocked(enterpriseRequest).mock.calls.filter(([path])=>path==='enterprise/members')).toHaveLength(2);
  view.unmount();client.clear();
});
