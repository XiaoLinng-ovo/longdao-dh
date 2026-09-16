import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { RbacRole, RbacRoleBinding } from '../../features/workspace/types';
import { RoleManagementPage } from './RoleManagementPage';

function createClient(overrides: { roles?: Partial<PlatformDataClient['rbac']['roles']>; roleBindings?: Partial<PlatformDataClient['rbac']['roleBindings']> } = {}): PlatformDataClient {
  const rbac = {
    roles: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async (input: { code: string; name: string; scope?: string }) => ({
        id: 'role-created',
        code: input.code,
        name: input.name,
        scope: input.scope ?? 'workspace',
        status: 'active',
        isSystem: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
      ...overrides.roles,
    },
    roleBindings: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'binding-created', workspaceId: '', membershipId: '', userId: '', userEmail: '', userDisplayName: '', roleId: '', roleCode: '', roleName: '', roleScope: 'workspace', resource: null, resourceId: null, actions: [], expiresAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
      ...overrides.roleBindings,
    },
    auditLogs: {
      list: vi.fn().mockResolvedValue({ items: [], total: 0, pageInfo: { page: 1, pageSize: 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false } }),
    },
  } as PlatformDataClient['rbac'];

  return { rbac } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <RoleManagementPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

const role: RbacRole = {
  id: 'r1',
  code: 'brand_operator',
  name: '品牌运营',
  scope: 'workspace',
  status: 'active',
  isSystem: true,
  createdAt: '2026-09-15T08:00:00.000Z',
  updatedAt: '2026-09-15T08:00:00.000Z',
};

const binding: RbacRoleBinding = {
  id: 'rb1',
  workspaceId: '20000000-0000-0000-0000-000000000001',
  membershipId: 'm1',
  userId: 'u1',
  userEmail: 'admin@longdao.local',
  userDisplayName: '管理员',
  roleId: 'r1',
  roleCode: 'platform_admin',
  roleName: '平台管理员',
  roleScope: 'workspace',
  resource: null,
  resourceId: null,
  actions: [],
  expiresAt: null,
  createdAt: '2026-09-15T08:00:00.000Z',
  updatedAt: '2026-09-15T08:00:00.000Z',
};

describe('RoleManagementPage', () => {
  it('renders roles and role bindings after loading', async () => {
    const client = createClient({
      roles: { list: vi.fn().mockResolvedValue([role]) },
      roleBindings: { list: vi.fn().mockResolvedValue([binding]) },
    });
    renderPage(client);

    await waitFor(() => expect(screen.getByText('品牌运营')).toBeInTheDocument());
    expect(screen.getByText('brand_operator')).toBeInTheDocument();
    expect(screen.getByText('管理员')).toBeInTheDocument();
  });

  it('renders empty states when no data exists', async () => {
    const client = createClient({ roles: { list: vi.fn().mockResolvedValue([]) }, roleBindings: { list: vi.fn().mockResolvedValue([]) } });
    renderPage(client);

    await waitFor(() => expect(screen.getByText('暂无角色。')).toBeInTheDocument());
    expect(screen.getByText('暂无角色绑定。')).toBeInTheDocument();
  });

  it('creates a role from the form', async () => {
    const create = vi.fn().mockResolvedValue(role);
    const client = createClient({ roles: { list: vi.fn().mockResolvedValue([]), create } });
    renderPage(client);

    fireEvent.change(screen.getByLabelText('角色编码'), { target: { value: 'agency_operator' } });
    fireEvent.change(screen.getByLabelText('角色名称'), { target: { value: '代理运营' } });
    fireEvent.click(screen.getByRole('button', { name: '创建角色' }));

    await waitFor(() => expect(create).toHaveBeenCalledWith({ code: 'agency_operator', name: '代理运营', scope: 'workspace' }));
  });

  it('renders an error state when roles cannot be loaded', async () => {
    const client = createClient({ roles: { list: vi.fn().mockRejectedValue(new Error('down')) } });
    renderPage(client);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('角色列表暂时无法加载'));
  });
});
