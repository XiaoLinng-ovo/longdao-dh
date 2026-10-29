import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SettingsPage } from './SettingsPage';
import { AuthSessionProvider } from '../../features/auth/auth-session';
import { settingsClient } from '../../services/settings-client';

const Card = ({ title, children }: any) => <section><h3>{title}</h3>{children}</section>;
const Status = ({ children, tone }: any) => <span data-tone={tone}>{children}</span>;

function renderSettings(path = '/settings', role = 'platform_admin', notify = vi.fn()) {
  return {
    notify,
    ...render(
      <MemoryRouter initialEntries={[path]}>
        <AuthSessionProvider>
          <Routes>
            <Route path="/settings/:section?" element={<SettingsPage role={role} notify={notify} Card={Card} Status={Status} />} />
          </Routes>
        </AuthSessionProvider>
      </MemoryRouter>,
    ),
  };
}

describe('SettingsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not expose an in-platform role switch for non-admin accounts', () => {
    renderSettings('/settings', 'brand_operator');
    expect(screen.queryByText('平台管理员')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '账号与平台设置' })).toBeInTheDocument();
    expect(screen.queryByText(/后端设置仅平台管理员可修改/)).not.toBeInTheDocument();
  });

  it('shows an explicit permission response when a non-admin opens a settings subpage', () => {
    renderSettings('/settings/ai', 'brand_operator');
    expect(screen.getByText('需要平台管理员权限')).toBeInTheDocument();
    expect(screen.getByText(/无法打开 AI 模型/)).toBeInTheDocument();
  });

  it('shows the backend settings navigation for platform administrators', async () => {
    renderSettings();
    expect(await screen.findByRole('heading', { name: '账号与平台设置' })).toBeInTheDocument();
    expect(screen.getAllByText('设置总览').length).toBeGreaterThan(0);
    expect(screen.getByText('数据源设置')).toBeInTheDocument();
    expect(screen.getByText('接口凭证')).toBeInTheDocument();
    expect(screen.getByText('业务规则')).toBeInTheDocument();
    expect(screen.queryByText('平台连接')).not.toBeInTheDocument();
    expect(screen.queryByText('账号与配置状态')).not.toBeInTheDocument();
  });

  it('renders the general settings editor from a paginated route', async () => {
    renderSettings('/settings/general');
    expect(await screen.findByRole('heading', { name: '账号与平台设置' })).toBeInTheDocument();
    expect((await screen.findAllByText('基础设置')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('平台名称')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存设置' })).toBeInTheDocument();
    expect(screen.queryByText('例如 Asia/Shanghai')).not.toBeInTheDocument();
  });

  it('retains collection credentials without showing advertising credentials', async () => {
    renderSettings('/settings/api-credentials');
    expect(await screen.findByRole('heading', { name: '巨量百应接口凭证' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '豆包联网采集接口凭证' })).toBeInTheDocument();
    expect(screen.queryByText(/千川/)).not.toBeInTheDocument();
  });

  it('preserves hidden advertising rules when saving the fission limit', async () => {
    const original = (await settingsClient.get()).sections['business-rules'];
    const update = vi.spyOn(settingsClient, 'update').mockResolvedValue({
      section: 'business-rules', values: original, updatedAt: new Date().toISOString(),
    });
    renderSettings('/settings/business-rules');
    const limit = await screen.findByLabelText(/单次裂变上限/);
    expect(screen.queryByLabelText(/止损累计消耗/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/单次预算增幅/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/点击归因窗口/)).not.toBeInTheDocument();
    fireEvent.change(limit, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('business-rules', { ...original, maxFissionCount: 3 }));
  });

  it('shows creation queues without advertising and order sync queues', async () => {
    const snapshot = await settingsClient.get();
    snapshot.system.queues = ['generation', 'material-processing', 'outbox-dispatch', 'campaign-sync', 'order-sync']
      .map((name) => ({ name, configured: true }));
    vi.spyOn(settingsClient, 'get').mockResolvedValue(snapshot);
    renderSettings('/settings/infrastructure');
    expect(await screen.findByText('generation')).toBeInTheDocument();
    expect(screen.getByText('material-processing')).toBeInTheDocument();
    expect(screen.getByText('outbox-dispatch')).toBeInTheDocument();
    expect(screen.queryByText('campaign-sync')).not.toBeInTheDocument();
    expect(screen.queryByText('order-sync')).not.toBeInTheDocument();
  });
});
