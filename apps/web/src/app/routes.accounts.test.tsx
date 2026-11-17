import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from './App';
import { PlatformRouter } from './router';

vi.mock('../features/auth/useRole', async (importOriginal) => ({ ...await importOriginal<typeof import('../features/auth/useRole')>(), useRole: () => ({ role: 'platform_admin', setRole: vi.fn() }) }));
vi.mock('../pages/ad-accounts/AdAccountsPage', () => ({ AdAccountsPage: () => <h2>广告账户路由已连接</h2> }));

describe('广告账户导航', () => {
  it('redirects the hidden account route to product selection', async () => {
    render(<MemoryRouter initialEntries={['/ad-accounts']}><AppProviders><PlatformRouter /></AppProviders></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '广告账户路由已连接' })).not.toBeInTheDocument();
    expect(screen.queryByText('页面不存在')).not.toBeInTheDocument();
  });
});
