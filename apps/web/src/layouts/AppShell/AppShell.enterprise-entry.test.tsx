import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppShell } from './AppShell';
import { defaultPersistedWorkflow } from '../../app/types';
import { prepareWorkflowLeave } from '../../services/workflow-leave-guard';
import type { Role } from '../../features/auth/roles';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
vi.mock('../../services/appeals-api',()=>({appealsApi:{notifications:vi.fn(async()=>({items:[],total:0,unread:0,page:1}))}}));

const auth = vi.hoisted(() => ({
  mode: 'server',
  session: { id: 'member', displayName: '员工', email: 'member@example.test', workspaceId: 'workspace' as string | null },
  logout: vi.fn(),
}));
vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => auth }));
vi.mock('../../services/workflow-leave-guard', () => ({ prepareWorkflowLeave: vi.fn() }));

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname}{search}</output>;
}

function show(role: Role = 'brand_operator', path = '/dashboard') {
  const notify = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={[path]}>
    <AppShell role={role} state={defaultPersistedWorkflow} notify={notify}><LocationProbe /></AppShell>
  </MemoryRouter></QueryClientProvider>);
  return notify;
}

function showAccountMenu(role?: Role) {
  const notify = show(role);
  fireEvent.click(screen.getByRole('button', { name: '打开用户信息' }));
  return notify;
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.mode = 'server';
  auth.session.workspaceId = 'workspace';
  vi.mocked(prepareWorkflowLeave).mockResolvedValue(undefined);
});

describe('enterprise account menu entry', () => {
  it('opens join enterprise from the account menu after saving the active workflow', async () => {
    showAccountMenu();
    const menu = screen.getByRole('region', { name: '用户信息' });
    const entry = within(menu).getByRole('link', { name: '加入企业' });
    expect(entry).toHaveAttribute('href', '/join-enterprise');
    expect(within(screen.getByRole('navigation', { name: '主导航' })).queryByRole('link', { name: '加入企业' })).not.toBeInTheDocument();
    fireEvent.click(entry);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/join-enterprise'));
    expect(prepareWorkflowLeave).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region', { name: '用户信息' })).not.toBeInTheDocument();
  });

  it('keeps the current page when the workflow cannot be saved', async () => {
    vi.mocked(prepareWorkflowLeave).mockRejectedValueOnce(new Error('草稿未保存'));
    const notify = showAccountMenu();
    fireEvent.click(screen.getByRole('link', { name: '加入企业' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('草稿未保存'));
    expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
  });

  it('does not offer enterprise membership to platform admins', () => {
    showAccountMenu('platform_admin');
    expect(screen.queryByRole('link', { name: '加入企业' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '账户信息' })).toBeInTheDocument();
  });

  it('does not expose the real invitation flow in local demo mode', () => {
    auth.mode = 'mock';showAccountMenu();
    expect(screen.queryByRole('link', { name: '加入企业' })).not.toBeInTheDocument();
  });
  it('keeps global settings discoverable for independent platform administrators', () => {
    auth.session.workspaceId = null;
    show('platform_admin');
    const navigation = screen.getByRole('navigation', { name: '主导航' });
    expect(within(navigation).getByRole('link', { name: '设置' })).toHaveAttribute('href', '/settings');
    expect(within(navigation).queryByRole('link', { name: '资源中心' })).not.toBeInTheDocument();
  });
  it('does not grant global settings to an unassigned ordinary account', () => {
    auth.session.workspaceId = null;
    show();
    expect(within(screen.getByRole('navigation', { name: '主导航' })).queryByRole('link', { name: '设置' })).not.toBeInTheDocument();
  });
});

describe('product selection compute shortcuts', () => {
  it('opens recharge in a new tab and links administrators directly to enterprise AI settings', async () => {
    show('tenant_admin', '/product-selection');
    const links = within(screen.getByRole('navigation', { name: '算力与 AI 配置' }));
    const recharge = links.getByRole('link', { name: '算力充值→' });
    expect(recharge).toHaveAttribute('href', 'https://ai.longdaoec.com');
    expect(recharge).toHaveAttribute('target', '_blank');
    expect(recharge).toHaveAttribute('rel', 'noopener noreferrer');
    const configure = links.getByRole('link', { name: '去配置' });
    expect(configure).toHaveAttribute('href', '/enterprise?tab=ai');
    expect(configure).not.toHaveAttribute('target');
    fireEvent.click(configure);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/enterprise?tab=ai'));
    expect(prepareWorkflowLeave).toHaveBeenCalledOnce();
    expect(screen.queryByRole('link', { name: '算力充值→' })).not.toBeInTheDocument();
  });

  it('keeps the recharge link visible without exposing AI configuration to staff', () => {
    show('brand_operator', '/product-selection?q=服装');
    expect(screen.getByRole('link', { name: '算力充值→' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '去配置' })).not.toBeInTheDocument();
  });
});
