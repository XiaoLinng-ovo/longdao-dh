import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { BrandAccessGrantRecord, BrandSummary, WorkspaceSummary } from '../../features/workspace/types';
import { BrandAccessGrantsPage } from './BrandAccessGrantsPage';
import { useGlobalStore } from '../../app/providers/global-store';

const brands: BrandSummary[] = [
  { id: 'brand-1', workspaceId: 'ws-1', name: '龙道示范品牌', metadata: {}, createdAt: '2026-09-16T00:00:00.000Z' },
];
const workspaces: WorkspaceSummary[] = [
  { id: 'ws-1', name: '龙道数据集团', timezone: 'Asia/Shanghai', role: 'platform_admin' },
  { id: 'ws-2', name: '品牌增长中心', timezone: 'Asia/Shanghai', role: 'brand_operator' },
];
const grants: BrandAccessGrantRecord[] = [
  {
    id: 'grant-1',
    grantorWorkspaceId: 'ws-1',
    grantingWorkspaceId: 'ws-1',
    granteeWorkspaceId: 'ws-2',
    brandId: 'brand-1',
    brandName: '龙道示范品牌',
    resourceScope: '',
    actions: ['read'],
    startsAt: '2026-09-16T00:00:00.000Z',
    endsAt: '2026-10-16T00:00:00.000Z',
    revokedAt: null,
    createdBy: 'user-1',
    createdAt: '2026-09-16T00:00:00.000Z',
    updatedAt: '2026-09-16T00:00:00.000Z',
  },
];

function createClient() {
  const returnedGrants = [...grants];
  return {
    brands: { list: vi.fn().mockResolvedValue(brands) },
    workspaces: {
      list: vi.fn().mockResolvedValue(workspaces),
      select: vi.fn().mockResolvedValue(workspaces[0]),
      listMembers: vi.fn().mockResolvedValue([]),
      addMember: vi.fn(),
      updateMember: vi.fn(),
      removeMember: vi.fn(),
    },
    brandAccessGrants: {
      list: vi.fn().mockResolvedValue({ items: returnedGrants, total: returnedGrants.length, pageInfo: { page: 1, pageSize: 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false } }),
      create: vi.fn().mockImplementation(async (input) => {
        const grant: BrandAccessGrantRecord = {
          ...grants[0],
          id: 'grant-2',
          granteeWorkspaceId: input.granteeWorkspaceId,
          brandId: input.brandId,
          actions: input.actions,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
        };
        returnedGrants.push(grant);
        return grant;
      }),
      revoke: vi.fn().mockImplementation(async (id) => {
        const grant = returnedGrants.find((item) => item.id === id)!;
        grant.revokedAt = new Date().toISOString();
        return grant;
      }),
    },
  } as unknown as PlatformDataClient;
}

function renderPage(client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <BrandAccessGrantsPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('BrandAccessGrantsPage', () => {
  beforeEach(() => {
    useGlobalStore.setState({ currentWorkspace: workspaces[0] });
  });

  it('renders available brands and grants from data client', async () => {
    renderPage();
    expect((await screen.findAllByText('龙道示范品牌')).length).toBeGreaterThan(0);
    expect(screen.getByText('品牌数据授权')).toBeInTheDocument();
  });

  it('creates a brand access grant from selected workspace and brand', async () => {
    const client = createClient();
    renderPage(client);
    expect((await screen.findAllByText('龙道示范品牌')).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('被授权工作空间'), { target: { value: 'ws-2' } });
    fireEvent.change(screen.getByLabelText('品牌'), { target: { value: 'brand-1' } });
    fireEvent.click(screen.getByRole('button', { name: '创建授权' }));

    await waitFor(() => expect((client.brandAccessGrants as any).create).toHaveBeenCalled());
  });

  it('revokes an existing grant', async () => {
    const client = createClient();
    renderPage(client);
    fireEvent.click(await screen.findByRole('button', { name: '撤销授权' }));
    await waitFor(() => expect((client.brandAccessGrants as any).revoke).toHaveBeenCalledWith('grant-1'));
  });
});
