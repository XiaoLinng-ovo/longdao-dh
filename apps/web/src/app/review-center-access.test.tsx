import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../features/auth/roles';
import { AppProviders } from './App';
import { PlatformRouter } from './router';

const auth = vi.hoisted(() => ({ role: 'brand_operator' as Role, sessionRole: 'brand_operator' as Role, mode: 'mock' as 'mock' | 'server', workspaceId: 'access-workspace' as string | null }));
const reviewPage = vi.hoisted(() => vi.fn());
vi.mock('../features/auth/useRole', async importOriginal => ({
  ...await importOriginal<typeof import('../features/auth/useRole')>(),
  useRole: () => ({ role: auth.role, setRole: vi.fn() }),
}));
vi.mock('../features/auth/auth-session', async importOriginal => ({
  ...await importOriginal<typeof import('../features/auth/auth-session')>(),
  useAuthSession: () => ({ mode: auth.mode, status: 'authenticated', logout: vi.fn(),
    session: auth.mode === 'server' ? { id: 'access-user', email: 'access@test.invalid', displayName: 'Access test', role: auth.sessionRole, workspaceId: auth.workspaceId } : null }),
}));
vi.mock('../pages/platform-admin/TaskDiagnostics', () => ({
  TaskDiagnostics: () => { reviewPage(); return <h2>管理员任务诊断</h2>; },
}));
vi.mock('../pages/platform-admin/ErrorMonitorPage', () => ({ErrorMonitorPage:()=> <h2>错误监控中心</h2>}));
vi.mock('../pages/generation-tasks/GenerationTasksPage', () => ({GenerationTasksPage: () => <h2>我的生成任务</h2>}));

function openModule(path = '/review-center') {
  return render(<MemoryRouter initialEntries={[path]}><AppProviders><PlatformRouter /></AppProviders></MemoryRouter>);
}

describe('任务与成本模块的账号可见性', () => {
  beforeEach(() => {
    auth.role = 'brand_operator'; auth.sessionRole = 'brand_operator'; auth.mode = 'mock';
    auth.workspaceId = 'access-workspace';
    reviewPage.mockClear();
  });

  it.each<Role>(['brand_operator', 'agency_operator'])('对普通角色 %s 隐藏入口并阻止直接访问', async role => {
    auth.role = role;
    openModule();
    expect(await screen.findByRole('heading', { name: '我的生成任务' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /任务与成本|审核与成本/ })).not.toBeInTheDocument();
    expect(reviewPage).not.toHaveBeenCalled();
  });

  it('管理员仍可看到入口并访问页面', async () => {
    auth.role = 'platform_admin';
    openModule();
    expect(await screen.findByRole('heading', { name: '管理员任务诊断' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '任务与成本' })).not.toBeInTheDocument();
    expect(reviewPage).toHaveBeenCalled();
  });

  it('服务端普通账号不会继承旧管理员角色而闪现模块', async () => {
    auth.mode = 'server'; auth.role = 'platform_admin'; auth.sessionRole = 'brand_operator';
    openModule('/platform-admin/tasks');
    expect(await screen.findByRole('heading', { name: '暂无访问权限' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /任务与成本|审核与成本/ })).not.toBeInTheDocument();
    expect(reviewPage).not.toHaveBeenCalled();
  });
  it('无当前工作区的平台管理员仍能打开跨企业诊断', async () => {
    auth.mode = 'server'; auth.role = 'platform_admin'; auth.sessionRole = 'platform_admin'; auth.workspaceId = null;
    openModule('/platform-admin/tasks');
    expect(await screen.findByRole('heading', {name:'管理员任务诊断'})).toBeInTheDocument();
  });
  it.each<Role>(['brand_operator','agency_operator','tenant_admin'])('错误监控中心禁止 %s 直接访问', async role=>{
    auth.mode='server';auth.role='platform_admin';auth.sessionRole=role;
    openModule('/platform-admin/error-monitor');
    expect(await screen.findByRole('heading',{name:'暂无访问权限'})).toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'错误监控中心'})).not.toBeInTheDocument();
  });
  it('平台管理员无工作区也能打开错误监控中心', async()=>{
    auth.mode='server';auth.sessionRole='platform_admin';auth.workspaceId=null;
    openModule('/platform-admin/error-monitor');
    expect(await screen.findByRole('heading',{name:'错误监控中心'})).toBeInTheDocument();
  });
});
