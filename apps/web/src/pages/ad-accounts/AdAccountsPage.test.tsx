import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { AdAccount } from '../../features/workspace/types';
import { AdAccountsPage } from './AdAccountsPage';

const seedAccounts: AdAccount[] = [
  {
    id: 'ad-account-1',
    workspaceId: 'ws-1',
    platform: 'douyin',
    externalAccountId: 'dy-ad-1001',
    displayName: '抖音主账户',
    status: 'active',
    metadata: {},
    createdAt: '2026-09-16T00:00:00.000Z',
    updatedAt: '2026-09-16T00:00:00.000Z',
  },
];

function createClient() {
  const accounts = seedAccounts.map((item) => ({ ...item }));
  return {
    adAccounts: {
      list: vi.fn().mockResolvedValue({ items: accounts, total: accounts.length, pageInfo: { page: 1, pageSize: 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false } }),
      create: vi.fn().mockImplementation(async (input: { platform: string; externalAccountId: string; displayName: string }) => {
        const account: AdAccount = {
          id: 'ad-account-' + Date.now(),
          workspaceId: 'ws-1',
          platform: input.platform,
          externalAccountId: input.externalAccountId,
          displayName: input.displayName,
          status: 'active',
          metadata: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        accounts.unshift(account);
        return account;
      }),
      get: vi.fn(),
      update: vi.fn().mockImplementation(async (id: string, input: { status?: AdAccount['status'] }) => {
        const index = accounts.findIndex((item) => item.id === id);
        const updated = { ...accounts[index], status: input.status ?? accounts[index].status, updatedAt: new Date().toISOString() };
        accounts[index] = updated;
        return updated;
      }),
    },
  } as unknown as PlatformDataClient;
}

function renderPage(client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <AdAccountsPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('AdAccountsPage', () => {
  it('renders existing ad accounts', async () => {
    renderPage();
    expect(await screen.findByText('抖音主账户')).toBeInTheDocument();
    expect(screen.getByText('广告账户管理')).toBeInTheDocument();
  });

  it('creates an ad account', async () => {
    const client = createClient();
    renderPage(client);
    fireEvent.change(screen.getByLabelText('外部账户ID'), { target: { value: 'xhs-ad-2002' } });
    fireEvent.change(screen.getByLabelText('账户展示名'), { target: { value: '小红书电商账户' } });
    fireEvent.click(screen.getByRole('button', { name: '创建账户' }));

    await waitFor(() => expect((client.adAccounts as any).create).toHaveBeenCalledWith({ platform: 'douyin', externalAccountId: 'xhs-ad-2002', displayName: '小红书电商账户' }));
    expect(await screen.findByText('广告账户已创建，可用于投流计划。')).toBeInTheDocument();
  });

  it('updates an account status', async () => {
    const client = createClient();
    renderPage(client);
    fireEvent.click(await screen.findByRole('button', { name: '暂停' }));
    await waitFor(() => expect((client.adAccounts as any).update).toHaveBeenCalledWith('ad-account-1', { status: 'paused' }));
    expect(await screen.findByText('广告账户状态已更新。')).toBeInTheDocument();
  });
});