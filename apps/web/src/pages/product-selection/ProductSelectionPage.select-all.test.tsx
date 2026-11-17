import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Product, ProductSelectionPage as SelectionPageResult } from '../../features/workspace/types';
import { ProductSelectionPage } from './ProductSelectionPage';
import type { ProductList } from './product-selection-bulk';

const products: Product[] = Array.from({ length: 356 }, (_, index) => ({ id: 'p' + (index + 1), name: '商品' + (index + 1), category: '数码', subcategory: '耳机', leafCategory: '', gmv: 1000, growth: 1, conversionRate: 1, sales: 10 }));
function pageResult(page: number, items = products): SelectionPageResult {
  return { items: items.slice((page - 1) * 20, page * 20), total: items.length, page, pageSize: 20, totalPages: Math.ceil(items.length / 20), hasNextPage: page * 20 < items.length, hasPreviousPage: page > 1, source: 'server' };
}
function Harness({ listProducts, initialIds = [], changed = vi.fn() }: { listProducts: ProductList; initialIds?: string[]; changed?: (ids: string[]) => void }) {
  const [ids, setIds] = useState(initialIds);
  return <>
    <output data-testid="test.selected.ids">{JSON.stringify(ids)}</output>
    <ProductSelectionPage selectedProductIds={ids} listProducts={listProducts} onSelectedProductIdsChange={(next) => { changed(next); setIds(next); }} onConfirm={vi.fn()} />
  </>;
}
function selectedIds(): string[] {
  return JSON.parse(screen.getByTestId('test.selected.ids').textContent ?? '[]');
}
async function ready() {
  await waitFor(() => expect(screen.getByTestId('product.select.all')).toBeEnabled());
}

describe('ProductSelectionPage complete leaderboard selection', () => {
  it('selects all 356 instead of the current 20 plus one previous selection, and toggles cancel-all', async () => {
    const listProducts = vi.fn(async (input) => pageResult(input.page ?? 1));
    render(<Harness listProducts={listProducts} initialIds={products.slice(0, 21).map((product) => product.id)} />);
    await ready();
    expect(selectedIds()).toHaveLength(21);
    fireEvent.click(screen.getByTestId('product.select.all'));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('正在全选...');
    expect(screen.getByTestId('product.confirm')).toBeDisabled();
    await waitFor(() => expect(selectedIds()).toEqual(products.map((product) => product.id)));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('取消全选');
    expect(screen.getByTestId('product.select.all')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByTestId('product.card.p21');
    await ready();
    expect(screen.getByTestId('product.card.p40')).toHaveClass('checked');
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('取消全选');
    fireEvent.click(screen.getByTestId('product.select.all'));
    expect(selectedIds()).toEqual([]);
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('全选当前榜单');
    expect(screen.getByTestId('product.confirm')).toBeDisabled();
  });

  it('keeps all active filters on every page and cancel-all preserves selections outside the current result', async () => {
    const matched = products.slice(0, 45);
    const listProducts = vi.fn(async (input) => pageResult(input.page ?? 1, input.keyword === 'AI' ? matched : products));
    render(<Harness listProducts={listProducts} initialIds={['outside']} />);
    await ready();
    fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: 'AI' } });
    await waitFor(() => expect(screen.getByText('商品列表（共 45 条）')).toBeInTheDocument());
    await ready();
    listProducts.mockClear();
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(selectedIds()).toEqual(['outside', ...matched.map((product) => product.id)]));
    expect(listProducts).toHaveBeenCalledTimes(3);
    for (const [input] of listProducts.mock.calls) {
      expect(input).toEqual(expect.objectContaining({ keyword: 'AI', categoryPath: [], period: '7d', leaderboard: 'rank', priceRange: '全部GMV', pageSize: 20 }));
    }
    fireEvent.click(screen.getByTestId('product.select.all'));
    expect(selectedIds()).toEqual(['outside']);
  });

  it('handles legacy full arrays across displayed pages and updates the label after manual uncheck/recheck', async () => {
    const listProducts = vi.fn().mockResolvedValue(products.slice(0, 45));
    render(<Harness listProducts={listProducts} />);
    await ready();
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(selectedIds()).toHaveLength(45));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('取消全选');
    fireEvent.click(screen.getByTestId('product.select.p1'));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('全选当前榜单');
    fireEvent.click(screen.getByTestId('product.select.p1'));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('取消全选');
    fireEvent.click(screen.getByTestId('product.select.all'));
    expect(selectedIds()).toEqual([]);
  });

  it('leaves the existing selection and cards intact if a later page fails, and supports retry', async () => {
    let fail = true;
    const listProducts = vi.fn(async (input) => {
      if (input.page === 2 && fail) throw new Error('网络错误');
      return pageResult(input.page ?? 1);
    });
    render(<Harness listProducts={listProducts} initialIds={['p1']} />);
    await ready();
    fireEvent.click(screen.getByTestId('product.select.all'));
    await screen.findByText('全选当前榜单失败：网络错误');
    expect(selectedIds()).toEqual(['p1']);
    expect(screen.getByTestId('product.card.p1')).toBeInTheDocument();
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('全选当前榜单');
    fail = false;
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(selectedIds()).toHaveLength(356));
    expect(screen.queryByText('全选当前榜单失败：网络错误')).not.toBeInTheDocument();
  });

  it('does not apply late results after switching filters and stops loading the obsolete pages', async () => {
    let resolvePage: (result: SelectionPageResult) => void = () => undefined;
    const pending = new Promise<SelectionPageResult>((resolve) => { resolvePage = resolve; });
    const listProducts = vi.fn(async (input) => input.keyword === 'AI'
      ? pageResult(input.page ?? 1, [products[100]])
      : input.page === 2 ? pending : pageResult(input.page ?? 1));
    const changed = vi.fn();
    render(<Harness listProducts={listProducts} changed={changed} initialIds={['p1']} />);
    await ready();
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: 'AI' } });
    await screen.findByTestId('product.card.p101');
    await ready();
    await act(async () => { resolvePage(pageResult(2)); await pending; });
    expect(selectedIds()).toEqual(['p1']);
    expect(changed).not.toHaveBeenCalled();
    expect(listProducts).not.toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
    expect(screen.getByTestId('product.select.all')).toHaveTextContent('全选当前榜单');
  });

  it('allows clearing a selection while all pages are loading without a late request restoring it', async () => {
    let resolvePage: (result: SelectionPageResult) => void = () => undefined;
    const pending = new Promise<SelectionPageResult>((resolve) => { resolvePage = resolve; });
    const listProducts = vi.fn(async (input) => input.page === 2 ? pending : pageResult(input.page ?? 1));
    render(<Harness listProducts={listProducts} initialIds={['p1']} />);
    await ready();
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    const clearButton = screen.getByRole('button', { name: '清空选择' });
    expect(clearButton.closest('.sticky-confirm')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: '清空选择' })).toHaveLength(1);
    fireEvent.click(clearButton);
    expect(selectedIds()).toEqual([]);
    expect(screen.getByTestId('product.select.all')).toBeEnabled();
    await act(async () => { resolvePage(pageResult(2)); await pending; });
    expect(selectedIds()).toEqual([]);
    expect(listProducts).not.toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
  });
});
