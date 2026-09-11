import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsPage } from './SettingsPage';

const Card = ({ title, children }: any) => <section><h3>{title}</h3>{children}</section>;
const Status = ({ children, tone }: any) => <span data-tone={tone}>{children}</span>;

describe('SettingsPage', () => {
  it('switches roles and notifies the user', () => {
    const notify = vi.fn();
    const setRole = vi.fn();
    render(<MemoryRouter><SettingsPage role="brand_operator" setRole={setRole} notify={notify} Card={Card} Status={Status} /></MemoryRouter>);
    fireEvent.click(screen.getByText('平台管理员'));
    expect(setRole).toHaveBeenCalledWith('platform_admin');
    expect(notify).toHaveBeenCalledWith('已切换为平台管理员');
  });

  it('opens the account management action', () => {
    const notify = vi.fn();
    render(<MemoryRouter><SettingsPage role="brand_operator" setRole={vi.fn()} notify={notify} Card={Card} Status={Status} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    expect(notify).toHaveBeenCalledWith('账户设置已打开');
  });
});
