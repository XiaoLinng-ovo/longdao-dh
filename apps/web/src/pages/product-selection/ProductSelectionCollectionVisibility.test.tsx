import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AppRole } from '@longdao/contracts';
import type { BuyinCollectionOverview } from '../../features/workspace/types';

const authState = vi.hoisted(() => ({ role: 'tenant_admin' as AppRole }));

vi.mock('../../features/auth/auth-session', () => ({
  useOptionalAuthSession: () => ({
    mode: 'server',
    status: 'authenticated',
    session: {
      id: 'user-1',
      email: 'user@example.test',
      displayName: 'User',
      workspaceId: 'workspace-1',
      role: authState.role,
    },
  }),
}));

import { ProductSelectionPage } from './ProductSelectionPage';

const overview: BuyinCollectionOverview = {
  enabled: true,
  canManage: true,
  latestRun: {
    id: 'run-1',
    workspaceId: 'workspace-1',
    requestedBy: 'admin-1',
    triggerSource: 'manual',
    sourceMode: 'browser_legacy',
    connectionId: null,
    authorizationSubjectId: null,
    status: 'running',
    config: {
      deliveryMode: 'per-product-v1',
      industries: '4',
      subcategories: '1000003282',
      productsPerTarget: 20,
      videosPerProduct: 20,
      creatorLevel: '3',
      timeRanges: ['3'],
      sort: '2',
      refreshList: true,
    },
    exitCode: null,
    importSummary: null,
    errorMessage: null,
    startedAt: '2026-12-01T00:00:00.000Z',
    finishedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  schedule: null,
  progress: { completedCount: 1, totalCount: 20, nextStart: 2, nextEnd: 4 },
};

beforeEach(() => {
  authState.role = 'tenant_admin';
});

it.each<AppRole>(['tenant_admin', 'platform_admin'])('%s no longer sees the official Buyin connection entry', async role => {
  authState.role = role;
  const listProducts = vi.fn().mockResolvedValue([]);
  render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts}
    buyinCollections={{ status: vi.fn().mockResolvedValue(overview) }}
    onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);
  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
  expect(screen.queryByRole('region', { name: '百应连接' })).not.toBeInTheDocument();
  expect(screen.queryByText('百应官方授权')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '连接百应' })).not.toBeInTheDocument();
});

it.each<AppRole>(['tenant_admin', 'brand_operator', 'agency_operator'])('%s cannot request or see collector state', async (role) => {
  authState.role = role;
  const status = vi.fn().mockResolvedValue(overview);
  const listProducts = vi.fn().mockResolvedValue([]);

  render(<ProductSelectionPage
    selectedProductIds={[]}
    listProducts={listProducts}
    buyinCollections={{ status }}
    onSelectedProductIdsChange={vi.fn()}
    onConfirm={vi.fn()}
  />);

  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
  expect(status).not.toHaveBeenCalled();
  expect(screen.queryByText('正在采集商品与视频')).not.toBeInTheDocument();
  expect(screen.queryByTestId('buyin.collection.start')).not.toBeInTheDocument();
});

it('platform administrators can request and manage collector state', async () => {
  authState.role = 'platform_admin';
  const status = vi.fn().mockResolvedValue(overview);

  render(<ProductSelectionPage
    selectedProductIds={[]}
    listProducts={vi.fn().mockResolvedValue([])}
    buyinCollections={{ status }}
    onSelectedProductIdsChange={vi.fn()}
    onConfirm={vi.fn()}
  />);

  await waitFor(() => expect(status).toHaveBeenCalledOnce());
  expect(await screen.findByText('正在采集商品与视频')).toBeInTheDocument();
  expect(screen.getByTestId('buyin.collection.start')).toBeInTheDocument();
});

it('hides previously loaded collector state immediately after administrator demotion', async () => {
  authState.role = 'platform_admin';
  const status = vi.fn().mockResolvedValue(overview);
  const props = {
    selectedProductIds: [],
    listProducts: vi.fn().mockResolvedValue([]),
    buyinCollections: { status },
    onSelectedProductIdsChange: vi.fn(),
    onConfirm: vi.fn(),
  };
  const { rerender } = render(<ProductSelectionPage {...props} />);
  expect(await screen.findByText('正在采集商品与视频')).toBeInTheDocument();

  authState.role = 'tenant_admin';
  rerender(<ProductSelectionPage {...props} />);
  expect(screen.queryByText('正在采集商品与视频')).not.toBeInTheDocument();
  expect(screen.queryByTestId('buyin.collection.start')).not.toBeInTheDocument();
  expect(screen.queryByTestId('buyin.collection.schedule')).not.toBeInTheDocument();
});

it('ignores an in-flight collector response after administrator demotion', async () => {
  authState.role = 'platform_admin';
  let resolveStatus!: (value: BuyinCollectionOverview) => void;
  const status = vi.fn(() => new Promise<BuyinCollectionOverview>(resolve => { resolveStatus = resolve; }));
  const props = {
    selectedProductIds: [],
    listProducts: vi.fn().mockResolvedValue([]),
    buyinCollections: { status },
    onSelectedProductIdsChange: vi.fn(),
    onConfirm: vi.fn(),
  };
  const { rerender } = render(<ProductSelectionPage {...props} />);
  await waitFor(() => expect(status).toHaveBeenCalledOnce());
  authState.role = 'tenant_admin';
  rerender(<ProductSelectionPage {...props} />);
  await act(async () => { resolveStatus(overview); });
  expect(screen.queryByText('正在采集商品与视频')).not.toBeInTheDocument();
  expect(screen.queryByTestId('buyin.collection.start')).not.toBeInTheDocument();
});

it('shows a paused task error directly and hides it after administrator demotion', async () => {
  authState.role = 'platform_admin';
  const errorMessage = 'BUYIN_COLLECTOR_OUTPUT_NOT_WRITABLE';
  const paused = { ...overview, latestRun: { ...overview.latestRun!, status: 'paused' as const, errorMessage } };
  const props = {
    selectedProductIds: [], listProducts: vi.fn().mockResolvedValue([]),
    buyinCollections: { status: vi.fn().mockResolvedValue(paused) },
    onSelectedProductIdsChange: vi.fn(), onConfirm: vi.fn(),
  };
  const { rerender } = render(<ProductSelectionPage {...props} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(errorMessage);
  authState.role = 'tenant_admin';
  rerender(<ProductSelectionPage {...props} />);
  expect(screen.queryByText(errorMessage)).not.toBeInTheDocument();
});

it('shows skipped products and a partial result without presenting it as paused', async () => {
  authState.role = 'platform_admin';
  const partial = { ...overview, latestRun: { ...overview.latestRun!, status: 'partial' as const,
    importSummary: { committedProducts: 1, committedVideos: 20, skippedCount: 1 },
    errorMessage: '1 个商品尝试三次后已跳过' } };
  render(<ProductSelectionPage selectedProductIds={[]} listProducts={vi.fn().mockResolvedValue([])}
    buyinCollections={{ status: vi.fn().mockResolvedValue(partial) }}
    onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);
  expect(await screen.findByText('数据部分完成')).toBeInTheDocument();
  expect(screen.getByText(/已跳过 1 条商品/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('尝试三次');
  expect(screen.getByTestId('buyin.collection.start')).toHaveTextContent('立即采集');
});
