import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { PlatformConnection, PlatformConnectionCreateInput, PlatformConnectionSyncStatus } from '../../features/workspace/types';
import { PlatformConnectionsPage } from './PlatformConnectionsPage';

function createClient(overrides: Partial<PlatformDataClient['platformConnections']> = {}): PlatformDataClient {
  const platformConnections = {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockImplementation(async (input: PlatformConnectionCreateInput) => ({
      id: 'created-id',
      platformCode: input.platformCode,
      displayName: input.displayName,
      status: 'pending_authorization',
      authState: 'unauthorized',
      lastSyncAt: null,
      lastError: null,
    })),
    authorize: vi.fn().mockResolvedValue({ id: 'c1', platformCode: 'douyin', displayName: '抖音', status: 'authorized', authState: 'authorized', lastSyncAt: null, lastError: null }),
    refreshAuthorized: vi.fn().mockResolvedValue({ id: 'c1', platformCode: 'douyin', displayName: '抖音', status: 'authorized', authState: 'authorized', lastSyncAt: '2026-09-14T10:00:00.000Z', lastError: null }),
    revoke: vi.fn().mockResolvedValue({ id: 'c1', platformCode: 'douyin', displayName: '抖音', status: 'revoked', authState: 'revoked', lastSyncAt: null, lastError: null }),
    sync: vi.fn().mockResolvedValue({ id: 'c1', status: 'syncing', lastSyncAt: null, lastError: null }),
    syncMaterials: vi.fn().mockResolvedValue({ accepted: true, jobId: 'material-job-1', connectionId: 'c1', platformCode: 'douyin' }),
    syncOrders: vi.fn().mockResolvedValue({ connectionId: 'c1', platformCode: 'douyin', cursor: 'cursor-1', hasMore: false, result: { received: 3, imported: 2, updated: 1, skipped: 0, attributed: 2, unAttributed: 1, refunds: 1 } }),
    syncStatus: vi.fn().mockResolvedValue({ id: 'c1', status: 'idle', lastSyncAt: null, lastError: null }),
    ...overrides,
  } as PlatformDataClient['platformConnections'];

  return { platformConnections } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <PlatformConnectionsPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

const connection: PlatformConnection = {
  id: 'c1',
  platformCode: 'douyin',
  displayName: '抖音主账号',
  status: 'authorized',
  authState: 'authorized',
  lastSyncAt: '2026-09-14T02:00:00.000Z',
  lastError: null,
};

describe('PlatformConnectionsPage', () => {
  it('renders a loading state then shows connection rows', async () => {
    let resolveList: (value: PlatformConnection[]) => void = () => {};
    const list = vi.fn().mockReturnValue(new Promise<PlatformConnection[]>((resolve) => { resolveList = resolve; }));
    const client = createClient({ list });

    renderPage(client);

    expect(screen.getByText('正在加载平台连接...')).toBeInTheDocument();
    resolveList([connection]);
    await waitFor(() => expect(screen.getByText('抖音主账号')).toBeInTheDocument());
    expect(screen.getByText('douyin')).toBeInTheDocument();
    expect(screen.getAllByText('authorized').length).toBeGreaterThan(0);
    expect(list).toHaveBeenCalledWith({ page: 1, pageSize: 20, status: '', platformCode: '' });
  });

  it('renders an empty state when no connections exist', async () => {
    const client = createClient({ list: vi.fn().mockResolvedValue([]) });
    renderPage(client);
    await waitFor(() => expect(screen.getByText('暂无平台连接，请先创建连接。')).toBeInTheDocument());
  });

  it('renders an error state when connections cannot be loaded', async () => {
    const client = createClient({ list: vi.fn().mockRejectedValue(new Error('down')) });
    renderPage(client);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('平台连接暂时无法加载'));
  });

  it('creates a platform connection from the form', async () => {
    const create = vi.fn().mockResolvedValue({
      id: 'new-id', platformCode: 'wechat', displayName: '视频号小店', status: 'pending_authorization', authState: 'unauthorized', lastSyncAt: null, lastError: null,
    });
    const client = createClient({ list: vi.fn().mockResolvedValue([]), create });
    renderPage(client);

    fireEvent.change(screen.getByLabelText('新平台编码'), { target: { value: 'wechat' } });
    fireEvent.change(screen.getByLabelText('新展示名'), { target: { value: '视频号小店' } });
    fireEvent.click(screen.getByRole('button', { name: '创建连接' }));

    await waitFor(() => expect(create).toHaveBeenCalledWith({
      platformCode: 'wechat',
      displayName: '视频号小店',
    }));
  });

  it('invokes order sync and shows order sync result', async () => {
    const syncOrders = vi.fn().mockResolvedValue({ connectionId: 'c1', platformCode: 'douyin', cursor: 'cursor-1', hasMore: false, result: { received: 2, imported: 1, updated: 1, skipped: 0, attributed: 1, unAttributed: 1, refunds: 0 } });
    const client = createClient({ list: vi.fn().mockResolvedValue([connection]), syncOrders });
    renderPage(client);

    await waitFor(() => expect(screen.getByText('抖音主账号')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '同步订单' }));

    await waitFor(() => expect(syncOrders).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(screen.getByText(/订单同步完成：接收 2 单/)).toBeInTheDocument());
  });

  it('invokes sync, material sync, and revoke actions for a connection', async () => {
    const sync = vi.fn().mockResolvedValue({ id: 'c1', status: 'syncing', lastSyncAt: null, lastError: null } satisfies PlatformConnectionSyncStatus);
    const syncMaterials = vi.fn().mockResolvedValue({ accepted: true, jobId: 'material-job-1', connectionId: 'c1', platformCode: 'douyin' });
    const revoke = vi.fn().mockResolvedValue({ ...connection, status: 'revoked', authState: 'revoked' });
    const client = createClient({ list: vi.fn().mockResolvedValue([connection]), sync, syncMaterials, revoke });
    renderPage(client);

    await waitFor(() => expect(screen.getByText('抖音主账号')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '同步' }));
    fireEvent.click(screen.getByRole('button', { name: '同步素材' }));
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));

    await waitFor(() => expect(sync).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(syncMaterials).toHaveBeenCalledWith('c1'));
    expect(revoke).toHaveBeenCalledWith('c1');
    await waitFor(() => expect(screen.getByText(/syncing/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('素材同步任务已提交：material-job-1')).toBeInTheDocument());
  });
});
