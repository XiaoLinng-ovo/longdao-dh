import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { BuyinCollectionOverview, BuyinCollectionRun } from '../../features/workspace/types';
import { ProductSelectionPage } from './ProductSelectionPage';

it('pauses an active collection and resumes the same run', async () => {
  let latestRun: BuyinCollectionRun = {
    id: 'run-1',
    workspaceId: 'workspace-1',
    requestedBy: 'user-1',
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
      timeRanges: ['3', '4'],
      sort: '2',
      refreshList: true,
    },
    exitCode: null,
    importSummary: null,
    errorMessage: null,
    startedAt: '2026-11-04T08:00:00.000Z',
    finishedAt: null,
    createdAt: '2026-11-04T08:00:00.000Z',
    updatedAt: '2026-11-04T08:00:00.000Z',
  };
  const overview = (): BuyinCollectionOverview => ({
    enabled: true,
    canManage: true,
    latestRun,
    schedule: null,
    progress: { completedCount: 3, totalCount: 17, nextStart: 4, nextEnd: 6 },
  });
  const pause = vi.fn(async (runId: string) => {
    expect(runId).toBe('run-1');
    latestRun = { ...latestRun, status: 'paused', updatedAt: '2026-11-04T08:01:00.000Z' };
    return latestRun;
  });
  const resume = vi.fn(async (runId: string) => {
    expect(runId).toBe('run-1');
    latestRun = { ...latestRun, status: 'running', updatedAt: '2026-11-04T08:02:00.000Z' };
    return latestRun;
  });

  render(<ProductSelectionPage
    selectedProductIds={[]}
    listProducts={vi.fn().mockResolvedValue([])}
    buyinCollections={{ status: vi.fn(async () => overview()), pause, resume }}
    onSelectedProductIdsChange={vi.fn()}
    onConfirm={vi.fn()}
  />);

  const pauseButton = await screen.findByTestId('buyin.collection.pause');
  await waitFor(() => expect(pauseButton).toBeEnabled());
  expect(screen.getByText('正在采集商品与视频')).toBeInTheDocument();
  fireEvent.click(pauseButton);

  await waitFor(() => expect(pause).toHaveBeenCalledWith('run-1'));
  expect(await screen.findByText('采集已暂停')).toBeInTheDocument();
  expect(screen.getByTestId('buyin.collection.pause')).toHaveTextContent('已暂停');

  const resumeButton = screen.getByTestId('buyin.collection.start');
  expect(resumeButton).toHaveTextContent('继续采集');
  fireEvent.click(resumeButton);

  await waitFor(() => expect(resume).toHaveBeenCalledWith('run-1'));
  await waitFor(() => expect(screen.getByText('正在采集商品与视频')).toBeInTheDocument());
  expect(screen.getByTestId('buyin.collection.pause')).toBeEnabled();
});
