import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProductGrid } from './ProductGrid';

describe('ProductGrid', () => {
  it('优先展示采集文件中的原始指标，并移除卡片底部辅助小字', () => {
    render(
      <ProductGrid
        products={[{
          id: 'p1',
          name: '真实采集商品',
          category: '家居日用',
          subcategory: '',
          leafCategory: '',
          price: null,
          gmv: null,
          sales: null,
          growth: null,
          conversionRate: null,
          metadata: {
            collectedCreatorCount: 2,
            creatorCountDerivedFromVideoAppearances: true,
            observedPlayCountK: 18_000,
            playCountIsLowerBound: true,
            rawCollection: {
              priceRaw: '¥199',
              totalSalesAmountRaw: '50万-100万',
              salesCountRaw: '2.5万件',
              conversionRateRaw: '12.6%',
            },
          },
        }]}
        selectedProductIds={[]}
        period="近30天"
        leaderboard="rank"
        loading={false}
        error=""
        total={1}
        page={1}
        totalPages={1}
        onPageChange={vi.fn()}
        onToggleProduct={vi.fn()}
      />,
    );

    expect(screen.getByText('¥199')).toBeInTheDocument();
    expect(screen.getByText('50万-100万')).toBeInTheDocument();
    expect(screen.getByText('2.5万件')).toBeInTheDocument();
    expect(screen.getByText('12.6%')).toBeInTheDocument();
    expect(screen.getByText('已采集达人')).toBeInTheDocument();
    expect(screen.getByText('2人')).toBeInTheDocument();
    expect(screen.getByText('≥1800万')).toBeInTheDocument();
    expect(screen.getByTestId('product.score.p1')).toHaveTextContent('待补数据');
    expect(screen.queryByTestId('product.video-score.p1')).not.toBeInTheDocument();
    expect(screen.getByTestId('product.score.p1')).toHaveAttribute('title', expect.stringContaining('加权综合得分'));
    expect(screen.getByTestId('product.score.p1')).not.toHaveTextContent('商品评分');
    expect(screen.getByTestId('product.score.p1')).not.toHaveTextContent('短视频评分');
  });

  it('点击商品卡片或详情按钮打开详情，选择按钮仍只负责选中', () => {
    const onToggleProduct = vi.fn();
    render(
      <ProductGrid
        products={[{
          id: 'p-detail',
          name: '可查看详情的商品',
          category: '数码',
          subcategory: '智能设备',
          leafCategory: '',
          price: 99,
          gmv: 120000,
          sales: 300,
          growth: null,
          conversionRate: 8.5,
          imageUrl: 'https://example.com/product.webp',
          metadata: {
            brand: '示例品牌',
            productUrl: 'https://example.com/product',
            shortVideoSalesAmountRaw: '10万+',
          },
        }]}
        selectedProductIds={[]}
        period="近30天"
        leaderboard="rank"
        loading={false}
        error=""
        total={1}
        page={1}
        totalPages={1}
        onPageChange={vi.fn()}
        onToggleProduct={onToggleProduct}
      />,
    );

    expect(screen.getByRole('img', { name: '可查看详情的商品' })).toHaveClass('product-cover-image');
    fireEvent.click(screen.getByTestId('product.card.p-detail'));
    expect(screen.getByRole('dialog')).toHaveTextContent('商品详情');
    expect(screen.getByRole('dialog')).toHaveTextContent('示例品牌');
    expect(screen.getByRole('dialog')).toHaveTextContent('10万+');
    expect(screen.getByRole('link', { name: '打开商品链接' })).toHaveAttribute('href', 'https://example.com/product');
    expect(onToggleProduct).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '关闭商品详情' }));
    fireEvent.click(screen.getByRole('button', { name: '选择可查看详情的商品' }));
    expect(onToggleProduct).toHaveBeenCalledWith('p-detail');
  });

});
