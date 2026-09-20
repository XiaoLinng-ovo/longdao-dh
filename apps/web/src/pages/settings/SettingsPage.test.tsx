import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsPage } from './SettingsPage';
import { AuthSessionProvider } from '../../features/auth/auth-session';

const Card = ({ title, children }: any) => <section><h3>{title}</h3>{children}</section>;
const Status = ({ children, tone }: any) => <span data-tone={tone}>{children}</span>;

function renderSettings(notify = vi.fn()) {
  return {
    notify,
    ...render(<MemoryRouter><AuthSessionProvider><SettingsPage role="brand_operator" notify={notify} Card={Card} Status={Status} /></AuthSessionProvider></MemoryRouter>),
  };
}

describe('SettingsPage', () => {
  it('does not expose an in-platform role switch', () => {
    renderSettings();
    expect(screen.queryByText('平台管理员')).not.toBeInTheDocument();
    expect(screen.getByText(/权限由登录会话决定/)).toBeInTheDocument();
  });

  it('opens the account management action', () => {
    const { notify } = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    expect(notify).toHaveBeenCalledWith('账户设置已打开');
  });
  it('exposes model configuration only for the platform administrator', () => {
    render(<MemoryRouter><AuthSessionProvider><SettingsPage role="platform_admin" notify={vi.fn()} Card={Card} Status={Status} /></AuthSessionProvider></MemoryRouter>);
    expect(screen.getByRole('link', { name: '进入配置' })).toHaveAttribute('href', '/model-config');
    expect(screen.getByText('AI 大模型配置')).toBeInTheDocument();
  });
});

