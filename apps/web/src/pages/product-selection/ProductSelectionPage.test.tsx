import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ProductSelectionPage } from './ProductSelectionPage';

describe('ProductSelectionPage', () => {
  it('loads products from its service, filters them, and confirms the selection', async () => {
    const onSelectedProductIdsChange = vi.fn();
    const onConfirm = vi.fn();
    const listProducts = vi.fn().mockResolvedValue([
      { id: 'p1', name: '花知晓小雏菊腮红', category: '美妆', subcategory: '彩妆', leafCategory: '腮红', gmv: 486000, growth: 38.4, conversionRate: 7.8, sales: 12600 },
    ]);

    function Harness() {
      const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
      return <ProductSelectionPage selectedProductIds={selectedProductIds} listProducts={listProducts} onSelectedProductIdsChange={(ids) => {
        onSelectedProductIdsChange(ids);
        setSelectedProductIds(ids);
      }} onConfirm={onConfirm} />;
    }

    render(<Harness />);

    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ keyword: '' }));

    fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: '腮红' } });
    await waitFor(() => expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '腮红' })));

    fireEvent.click(screen.getByTestId('product.card.p1'));
    expect(onSelectedProductIdsChange).toHaveBeenLastCalledWith(['p1']);
    fireEvent.click(screen.getByTestId('product.confirm'));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('toggles a product off and selects every item in the current filtered list', async () => {
    const onSelectedProductIdsChange = vi.fn();
    const listProducts = vi.fn().mockResolvedValue([
      { id: 'p1', name: '商品一', category: '美妆', subcategory: '彩妆', leafCategory: '腮红', gmv: 1000, growth: 1, conversionRate: 1, sales: 10 },
      { id: 'p2', name: '商品二', category: '家居', subcategory: '生活', leafCategory: '小家电', gmv: 2000, growth: 2, conversionRate: 2, sales: 20 },
    ]);
    function Harness() {
      const [ids, setIds] = useState(['p1']);
      return <ProductSelectionPage selectedProductIds={ids} listProducts={listProducts} onSelectedProductIdsChange={(next) => { onSelectedProductIdsChange(next); setIds(next); }} onConfirm={vi.fn()} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('product.card.p1'));
    expect(onSelectedProductIdsChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByTestId('product.select.all'));
    expect(onSelectedProductIdsChange).toHaveBeenLastCalledWith(['p1', 'p2']);
  });

});