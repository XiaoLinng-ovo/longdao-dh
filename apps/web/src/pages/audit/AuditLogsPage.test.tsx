import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { RbacAuditLog } from '../../features/workspace/types';
import { AuditLogsPage } from './AuditLogsPage';

function createClient(list = vi.fn()): PlatformDataClient {
  const rbac = {
    roles: { list: vi.fn().mockResolvedValue([]), create: vi.fn() },
    roleBindings: { list: vi.fn().mockResolvedValue([]), create: vi.fn() },
    auditLogs: { list },
  } as PlatformDataClient['rbac'];

  return { rbac } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <AuditLogsPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

const log: RbacAuditLog = {
  id: 'a1',
  workspaceId: '20000000-0000-0000-0000-000000000001',
  actorUserId: 'u1',
  action: 'role.create',
  resourceType: 'role',
  resourceId: 'r1',
  requestId: 'req-1',
  result: 'success',
  details: {},
  createdAt: '2026-09-15T08:00:00.000Z',
};

describe('AuditLogsPage', () => {
  it('renders a loading state then shows audit log rows', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [log],
      total: 1,
      pageInfo: { page: 1, pageSize: 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
    });
    renderPage(createClient(list));

    expect(screen.getByText('正在加载审计日志...')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('role.create')).toBeInTheDocument());
    expect(screen.getByText('role')).toBeInTheDocument();
    expect(screen.getByText(/共 1 条记录/)).toBeInTheDocument();
  });

  it('renders an empty state when no logs exist', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      pageInfo: { page: 1, pageSize: 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false },
    });
    renderPage(createClient(list));

    await waitFor(() => expect(screen.getByText('暂无审计日志。')).toBeInTheDocument());
  });

  it('applies filters before reloading logs', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      pageInfo: { page: 1, pageSize: 20, totalPages: 0, hasNextPage: false, hasPreviousPage: false },
    });
    renderPage(createClient(list));

    fireEvent.change(screen.getByLabelText('操作'), { target: { value: 'role.create' } });
    fireEvent.change(screen.getByLabelText('资源类型'), { target: { value: 'role' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选日志' }));

    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, action: 'role.create', resourceType: 'role' }));
  });

  it('renders an error state when logs cannot be loaded', async () => {
    renderPage(createClient(vi.fn().mockRejectedValue(new Error('down'))));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('审计日志暂时无法加载'));
  });
});
