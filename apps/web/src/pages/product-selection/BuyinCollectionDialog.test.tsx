import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BuyinCollectionDialog } from './BuyinCollectionDialog';
import { ProductSelectionPage } from './ProductSelectionPage';
import type { BuyinCollectionOverview, BuyinCollectionRun } from '../../features/workspace/types';

const categories = [
  { id: '1000003282', name: '服装', industryId: '4', industryName: '服装' },
  { id: '1000000724', name: '休闲食品', industryId: '13', industryName: '食品饮料' },
];
const overview: BuyinCollectionOverview = { enabled: true, canManage: true, latestRun: null, schedule: null, progress: { completedCount: 0, totalCount: 0, nextStart: 1, nextEnd: 1 } };
const props = { selectedProductIds: [], listProducts: vi.fn().mockResolvedValue([]), onSelectedProductIdsChange: vi.fn(), onConfirm: vi.fn() };

it('searches approved categories and submits exactly one selected item', async () => {
  const onSubmit = vi.fn();
  render(<BuyinCollectionDialog busy={false} error="" loadCategories={async () => categories} onClose={vi.fn()} onSubmit={onSubmit} />);
  const submit = screen.getByRole('button', { name: '开始采集' });
  expect(submit).toBeDisabled();
  expect(screen.getByRole('textbox', { name: '搜索二级类目' })).toHaveFocus();
  await screen.findByRole('radio', { name: '服装 服装' });
  fireEvent.change(screen.getByRole('textbox', { name: '搜索二级类目' }), { target: { value: '食品' } });
  expect(screen.queryByRole('radio', { name: '服装 服装' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: '休闲食品 食品饮料' }));
  fireEvent.click(submit);
  expect(onSubmit).toHaveBeenCalledWith(categories[1]);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('shows category load failure and retries without enabling an empty selection', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(categories);
  render(<BuyinCollectionDialog busy={false} error="" loadCategories={load} onClose={vi.fn()} onSubmit={vi.fn()} />);
  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: '开始采集' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findAllByRole('radio')).toHaveLength(2);
});

it('opens the selector before creating a run and sends only the selected category', async () => {
  const start = vi.fn().mockResolvedValue(null);
  render(<ProductSelectionPage {...props} buyinCollections={{ status: async () => overview, categories: async () => categories, start }} />);
  const startButton = await screen.findByTestId('buyin.collection.start');
  expect(screen.queryByText(/当前空间尚无采集记录/)).not.toBeInTheDocument();
  fireEvent.click(startButton);
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('radio', { name: '休闲食品 食品饮料' }));
  fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
  await waitFor(() => expect(start).toHaveBeenCalledWith({ config: { industries: '13', subcategories: '1000000724' } }));
});

it('does not expose collection controls or fetch collector categories for ordinary users', async () => {
  const load = vi.fn();
  await act(async () => {
    render(<ProductSelectionPage {...props} buyinCollections={{ status: async () => ({ ...overview, canManage: false }), categories: load, start: vi.fn() }} />);
  });
  expect(screen.queryByText(/当前空间尚无采集记录/)).not.toBeInTheDocument();
  expect(screen.queryByTestId('buyin.collection.start')).not.toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
});

it('never resumes a paused legacy batch and offers explicit termination', async () => {
  const run: BuyinCollectionRun = { id: 'legacy', workspaceId: 'w', requestedBy: 'u', triggerSource: 'manual', sourceMode: 'browser_legacy', connectionId: null, authorizationSubjectId: null, status: 'paused',
    config: { industries: '4,7,13', subcategories: 'all', productsPerTarget: 20, videosPerProduct: 20, creatorLevel: '3', timeRanges: ['3','4'], sort: '2', refreshList: true },
    exitCode: null, importSummary: null, errorMessage: null, startedAt: null, finishedAt: null, createdAt: '', updatedAt: '' };
  const resume = vi.fn();
  render(<ProductSelectionPage {...props} buyinCollections={{ status: async () => ({ ...overview, latestRun: run }), resume }} />);
  expect(await screen.findByTestId('buyin.collection.start')).toBeDisabled();
  expect(screen.getByRole('button', { name: '结束任务' })).toBeEnabled();
  expect(resume).not.toHaveBeenCalled();
});
