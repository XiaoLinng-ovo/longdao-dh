import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from './App';
const state=vi.hoisted(()=>({status:'authenticated',mode:'server',session:{id:'new-user',email:'new@example.test',displayName:'新用户',workspaceId:null as string|null,role:null as string|null}}));
vi.mock('./features/auth/auth-session',()=>({useAuthSession:()=>({...state,logout:vi.fn()}),AuthSessionProvider:({children}:{children:ReactNode})=>children}));
vi.mock('./features/auth/useRole',()=>({RoleProvider:({children}:{children:ReactNode})=>children}));
vi.mock('./features/system/ServerHealthGate',()=>({ServerHealthGate:({children}:{children:ReactNode})=>children}));
vi.mock('./features/system/BuildUpdateGuard',()=>({BuildUpdateGuard:()=>null}));
vi.mock('./app/AuthenticatedApp',()=>({default:()=> <div>已进入工作台</div>}));
beforeEach(()=>{state.session.workspaceId=null;state.session.role=null;window.history.replaceState(null,'','/');});
it('routes an unassigned account to create or join, without loading workspace APIs',async()=>{
  render(<App/>);await screen.findByRole('heading',{name:'选择企业归属'});
  expect(screen.getByRole('link',{name:'加入企业'})).toHaveAttribute('href','/join-enterprise');
  fireEvent.click(screen.getByRole('button',{name:'创建企业'}));
  expect(screen.getByLabelText('企业名称')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'创建并进入企业'})).toBeDisabled();
});
it('keeps account and logout inside the top-right profile menu',async()=>{
  render(<App/>);await screen.findByRole('heading',{name:'选择企业归属'});
  expect(screen.queryByRole('button',{name:'退出登录'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'打开用户信息'}));
  expect(screen.getByRole('link',{name:'账户信息'})).toHaveAttribute('href','/account');
  expect(screen.getByRole('button',{name:'退出登录'})).toBeInTheDocument();
  fireEvent.keyDown(window,{key:'Escape'});
  expect(screen.queryByRole('button',{name:'退出登录'})).not.toBeInTheDocument();
});
it.each(['platform','tenant'])('does not send %s accounts to self-service onboarding',async kind=>{
  if(kind==='platform')state.session.role='platform_admin';else state.session.workspaceId='workspace';
  render(<App/>);await screen.findByText('已进入工作台');
  expect(screen.queryByText('选择企业归属')).not.toBeInTheDocument();
});
