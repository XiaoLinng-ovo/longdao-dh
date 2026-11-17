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

    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ keyword: '' }));

    fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: '腮红' } });
    await waitFor(() => expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '腮红' })));

    fireEvent.click(screen.getByTestId('product.select.p1'));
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
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('product.select.p1'));
    expect(onSelectedProductIdsChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByTestId('product.select.all'));
    await waitFor(() => expect(onSelectedProductIdsChange).toHaveBeenLastCalledWith(['p1', 'p2']));
  });

});
  it('默认按每页20条展示商品，并把GMV筛选和四级类目条件传给服务', async () => {
    const products = Array.from({ length: 20 }, (_, index) => ({
      id: `p-${index + 1}`,
      name: `投影机商品${index + 1}`,
      category: '办公设备',
      subcategory: '投影机类',
      leafCategory: '投影机',
      gmv: 200000 + index,
      growth: 10,
      conversionRate: 3,
      sales: 100 + index,
    }));
    const listProducts = vi.fn().mockResolvedValue({
      items: products,
      total: 80,
      page: 1,
      pageSize: 20,
      totalPages: 4,
      hasNextPage: true,
      hasPreviousPage: false,
      source: 'mock',
    });

    render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('product.card.p-1')).toBeInTheDocument());
    expect(screen.getAllByTestId(/^product\.card\./)).toHaveLength(20);
    expect(screen.getByText('商品列表（共 80 条）')).toBeInTheDocument();
    expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20 }));

    fireEvent.change(screen.getByTestId('product.filter.price'), { target: { value: '200-500K' } });
    await waitFor(() => expect(listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ priceRange: '200-500K', page: 1, pageSize: 20 })));
  });

  it('精确条件无结果时展示服务端 fallback 提示而不是空白结果', async () => {
    const listProducts = vi.fn().mockResolvedValue({
      items: [{ id: 'fallback-1', name: '同类推荐商品', category: '办公设备', subcategory: '投影机类', leafCategory: '投影机', gmv: 250000, growth: 12, conversionRate: 4, sales: 120 }],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
      source: 'mock',
      fallback: true,
      fallbackReason: '当前关键词暂无精确结果，已保留行业、类目和 GMV 条件展示同类目推荐',
    });

    render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('product.card.fallback-1')).toBeInTheDocument());
    expect(screen.getByText('已为你展示推荐商品')).toBeInTheDocument();
    expect(screen.getByText('当前关键词暂无精确结果，已保留行业、类目和 GMV 条件展示同类目推荐')).toBeInTheDocument();
  });

describe('ProductSelectionPage mode switch', () => {
  it('requests products separately when switching between creator and merchant modes', async () => {
    const listProducts = vi.fn().mockResolvedValue([]);
    render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    const creatorButton = screen.getByTestId('product.mode.creator');
    const merchantButton = screen.getByTestId('product.mode.merchant');
    await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
    expect(creatorButton).toHaveAttribute('aria-pressed', 'true');
    expect(merchantButton).toHaveAttribute('aria-pressed', 'false');
    const initialRequest = listProducts.mock.calls[0][0];

    fireEvent.click(merchantButton);
    expect(creatorButton).toHaveAttribute('aria-pressed', 'false');
    expect(merchantButton).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(2));
    expect(initialRequest).toMatchObject({ selectionMode: 'creator' });
    expect(listProducts.mock.calls[1][0]).toEqual({ ...initialRequest, selectionMode: 'merchant' });

    fireEvent.click(creatorButton);
    await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(3));
    expect(listProducts.mock.calls[2][0]).toEqual(initialRequest);
  });
});


describe('选品空结果原因', () => {
  it.each([
    ['mode_unavailable', '尚无达人选品数据'],
    ['period_unavailable', '请切换时间窗口或补充该周期采集'],
    ['no_data', '尚未采集或导入商品'],
    ['no_match', '没有匹配商品，请清除关键词'],
  ])('显示服务端确认的 %s 原因和操作建议', async (emptyReason, message) => {
    const listProducts = vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 0, source: 'server', emptyReason });
    render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
    expect(screen.queryByText('当前筛选暂无商品，请放宽关键词或清除类目条件。')).not.toBeInTheDocument();
  });
});
