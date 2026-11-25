import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PERMISSIONS, can } from './permissions';
import { ROLES, ROLE_LABELS, type Role } from './roles';
import { RoleProvider } from './useRole';
import { AuthSessionProvider } from './auth-session';
import { PlatformStateProvider } from '../../app/usePlatformState';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import { PlatformRouter } from '../../app/router';
import { AppShell } from '../../layouts/AppShell/AppShell';
import { defaultPersistedWorkflow } from '../../app/types';
import { QueryClientProvider } from '../../app/providers/query-provider';

function renderRouterAt(role: Role, path: string) {
  return render(<PlatformRouter />, {
    wrapper: ({ children }) => (
      <QueryClientProvider>
        <RoleProvider initialRole={role}>
          <AuthSessionProvider>
            <PlatformStateProvider>
              <PlatformDataProvider>
                <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
              </PlatformDataProvider>
            </PlatformStateProvider>
          </AuthSessionProvider>
        </RoleProvider>
      </QueryClientProvider>
    ),
  });
}

describe('role permission matrix', () => {
  it('grants brand operators product write but not finance', () => {
    expect(can('brand_operator', PERMISSIONS.productsWrite)).toBe(true);
    expect(can('brand_operator', PERMISSIONS.financeRead)).toBe(false);
  });

  it('keeps creative capabilities available to ordinary users', () => {
    expect(can('brand_operator', PERMISSIONS.videosWrite)).toBe(true);
    expect(can('brand_operator', PERMISSIONS.contentWrite)).toBe(true);
    expect(can('brand_operator', PERMISSIONS.campaignsWrite)).toBe(true);
  });

  it('does not expose the retired creator role', () => {
    expect(ROLES).not.toContain('creator');
    expect(ROLE_LABELS).not.toHaveProperty('creator');
  });

  it('grants agency operators finance access', () => {
    expect(can('agency_operator', PERMISSIONS.financeRead)).toBe(true);
  });

  it('grants the platform admin every known permission', () => {
    expect(Object.values(PERMISSIONS).every((permission) => can('platform_admin', permission))).toBe(true);
  });
});

describe('platform state finance exposure', () => {
  function renderAppShellAt(role: Role, path: string) {
    return render(
      <QueryClientProvider><MemoryRouter initialEntries={[path]}>
        <AuthSessionProvider><AppShell role={role} state={defaultPersistedWorkflow} notify={() => undefined}>
          {null}
        </AppShell></AuthSessionProvider>
      </MemoryRouter></QueryClientProvider>,
    );
  }

  it('hides the finance nav from brand operators', () => {
    renderAppShellAt('brand_operator', '/dashboard');
    expect(screen.queryByRole('link', { name: /财务看板/ })).not.toBeInTheDocument();
  });

  it('keeps disabled finance hidden even for agency operators', () => {
    renderAppShellAt('agency_operator', '/dashboard');
    expect(screen.queryByRole('link', { name: /财务看板/ })).not.toBeInTheDocument();
  });

  it('keeps disabled finance hidden even for platform admins', () => {
    renderAppShellAt('platform_admin', '/dashboard');
    expect(screen.queryByRole('link', { name: /财务看板/ })).not.toBeInTheDocument();
  });

  it('redirects the hidden finance route for brand operators', async () => {
    renderRouterAt('brand_operator', '/finance');
    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
  });

  it('redirects the hidden finance route for agency operators', async () => {
    renderRouterAt('agency_operator', '/finance');
    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
  });

  it('redirects the hidden finance route for platform admins', async () => {
    renderRouterAt('platform_admin', '/finance');
    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
  });
});
