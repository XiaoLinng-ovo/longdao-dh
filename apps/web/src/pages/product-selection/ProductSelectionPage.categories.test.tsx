import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../services/mock-api';
import { ProductSelectionPage } from './ProductSelectionPage';

const api = vi.hoisted(() => ({ categories: vi.fn(), filterOptions: vi.fn() }));
vi.mock('../../services/api-client', () => ({ apiClient: { productSelection: api } }));

describe('ProductSelectionPage category filters', () => {
  beforeEach(async () => {
    const categories = await createMockApi().productSelection.categories();
    api.categories.mockReset().mockResolvedValue(categories);
    api.filterOptions.mockReset().mockImplementation(async ({ industry }) => {
      const scoped = await createMockApi().productSelection.categories({ industry });
      return { ...scoped, periods: [], leaderboards: [], gmvRanges: [] };
    });
  });

  it('sends all three category levels, resets descendants and restores branches after clearing', async () => {
    const listProducts = vi.fn().mockResolvedValue({ items: [], total: 40, page: 1, totalPages: 2, pageSize: 20 });
    render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('行业')).toBeEnabled());
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    await waitFor(() => expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));

    const choose = async (label: string, value: string) => {
      const previousRequests = listProducts.mock.calls.length;
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      await waitFor(() => expect(listProducts.mock.calls.length).toBeGreaterThan(previousRequests));
    };
    await choose('行业', '美妆');
    await choose('一级类目', '面部护肤');
    await choose('二级类目', '防晒护理');
    await choose('三级类目', '面膜');
    expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({
      industry: '美妆', category: '面部护肤', subcategory: '防晒护理', leafCategory: '面膜',
      categoryPath: ['美妆', '面部护肤', '防晒护理', '面膜'], page: 1,
    }));
    await waitFor(() => expect(api.filterOptions).toHaveBeenLastCalledWith(expect.objectContaining({ categoryPath: ['美妆', '面部护肤', '防晒护理', '面膜'] })));

    await choose('二级类目', '面膜护理');
    expect(screen.getByLabelText('三级类目')).toHaveValue('全部三级类目');
    await choose('三级类目', '精华');
    await choose('一级类目', '香水彩妆');
    expect(screen.getByLabelText('二级类目')).toHaveValue('全部二级类目');
    expect(screen.getByLabelText('三级类目')).toHaveValue('全部三级类目');
    await choose('行业', '家居');
    expect(screen.getByLabelText('一级类目')).toHaveValue('全部一级类目');
    expect(within(screen.getByLabelText('一级类目')).getByRole('option', { name: '厨房用品' })).toBeInTheDocument();
    await choose('一级类目', '厨房用品');
    await choose('二级类目', '锅具餐具');
    await choose('三级类目', '苹果');
    expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ leafCategory: '苹果', categoryPath: ['家居', '厨房用品', '锅具餐具', '苹果'] }));

    fireEvent.click(screen.getByTestId('product.category.clear'));
    await waitFor(() => expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ categoryPath: [], industry: undefined, category: undefined, subcategory: undefined, leafCategory: undefined, page: 1 })));
    expect(within(screen.getByLabelText('一级类目')).getByRole('option', { name: '面部护肤' })).toBeInTheDocument();
    expect(within(screen.getByLabelText('一级类目')).getByRole('option', { name: '厨房用品' })).toBeInTheDocument();
  });
});
