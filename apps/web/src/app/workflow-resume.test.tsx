import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';
import { apiClient } from '../services/api-client';
import { WORKFLOW_STORAGE_KEY } from './types';

describe('unfinished selection workflow', () => {
  it('preserves products, videos, filters, favorites and page through return navigation and reload', async () => {
    const list = vi.spyOn(apiClient.productSelection, 'list').mockImplementation(async (filters) => ({
      items: [{ id: 'p1', name: '品牌商品', category: '美妆', subcategory: '彩妆', leafCategory: '腮红', gmv: 486000, growth: 38, conversionRate: 7, sales: 1200 }],
      total: 40, page: filters.page ?? 1, pageSize: 20, totalPages: 2,
      hasNextPage: filters.page !== 2, hasPreviousPage: filters.page === 2, source: 'mock',
    }));
    try {
      const app = render(<App />);
      await screen.findByTestId('product.card.p1', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('product.mode.merchant'));
      fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: '品牌' } });
      fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
      await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '品牌', page: 2 })));
      fireEvent.click(screen.getByTestId('product.select.p1'));
      fireEvent.click(screen.getByTestId('product.confirm'));
      await screen.findByTestId('video.card.v1');
      fireEvent.click(screen.getByTestId('video.select.v1'));
      fireEvent.click(screen.getByTestId('video.favorite.toggle.v1'));
      fireEvent.change(screen.getByTestId('video.sort.select'), { target: { value: 'views' } });
      await screen.findByTestId('video.card.v1');

      fireEvent.click(screen.getByRole('link', { name: '数据选品' }));
      expect(await screen.findByTestId('product.filter.search')).toHaveValue('品牌');
      expect(screen.getByTestId('product.mode.merchant')).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => expect(screen.getByTestId('product.card.p1')).toHaveClass('checked'));
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '品牌', page: 2 }));
      fireEvent.click(screen.getByTestId('product.confirm'));
      await waitFor(() => expect(screen.getByTestId('video.card.v1')).toHaveClass('checked'));
      expect(screen.getByTestId('video.sort.select')).toHaveValue('views');
      expect(screen.getByTestId('video.favorite.toggle.v1')).toHaveClass('on');

      app.unmount();
      const reloaded = render(<App />);
      await waitFor(() => expect(screen.getByTestId('video.card.v1')).toHaveClass('checked'));
      expect(screen.getByTestId('video.scope.selected')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('video.sort.select')).toHaveValue('views');
      expect(screen.getByTestId('video.favorite.toggle.v1')).toHaveClass('on');
      fireEvent.click(screen.getByRole('link', { name: '数据选品' }));
      await waitFor(() => expect(screen.getByTestId('product.card.p1')).toHaveClass('checked'));
      expect(screen.getByTestId('product.filter.search')).toHaveValue('品牌');
      expect(screen.getByTestId('product.mode.merchant')).toHaveAttribute('aria-pressed', 'true');
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));

      fireEvent.click(screen.getByTestId('product.select.p1'));
      await waitFor(() => expect(JSON.parse(localStorage.getItem(WORKFLOW_STORAGE_KEY)!).selectedVideoIds).toEqual([]));
      reloaded.unmount();
    } finally { list.mockRestore(); }
  });
});
