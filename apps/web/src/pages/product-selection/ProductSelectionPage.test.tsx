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
});
