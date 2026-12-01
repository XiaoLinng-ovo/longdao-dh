import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ProductSelectionCategories } from '../../features/workspace/types';
import { describe, expect, it, vi } from 'vitest';
import { ProductFilters } from './ProductFilters';

const makeBaseProps = () => ({
  industry: '全部行业',
  category: '全部一级类目',
  subcategory: '全部二级类目',
  leafCategory: '全部三级类目',
  period: '近7天',
  leaderboard: 'rank',
  priceRange: '全部GMV',
  keyword: '',
  onIndustryChange: vi.fn(),
  onCategoryChange: vi.fn(),
  onSubcategoryChange: vi.fn(),
  onLeafCategoryChange: vi.fn(),
  onPeriodChange: vi.fn(),
  onLeaderboardChange: vi.fn(),
  onPriceRangeChange: vi.fn(),
  onKeywordChange: vi.fn(),
  onClearCategory: vi.fn(),
});

describe('ProductFilters', () => {
  const categories: ProductSelectionCategories = {
    industries: [{ id: 'i1', name: '美妆', level: 'industry' }, { id: 'i2', name: '家居', level: 'industry' }],
    categories: [{ id: 'c1', name: '面部护肤', level: 'category', parentId: 'i1' }, { id: 'c2', name: '厨房用品', level: 'category', parentId: 'i2' }],
    subcategories: [{ id: 's1', name: '防晒护理', level: 'subcategory', parentId: 'c1' }, { id: 's2', name: '锅具餐具', level: 'subcategory', parentId: 'c2' }],
    leafCategories: [{ id: 'l1', name: '防晒霜', level: 'leaf', parentId: 's1' }, { id: 'l2', name: '平底锅', level: 'leaf', parentId: 's2' }],
    source: 'test',
  };

  it('renders industry and all three category levels', () => {
    render(<ProductFilters {...makeBaseProps()} />);

    expect(screen.getByRole('region', { name: '类目筛选' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '类目筛选' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('行业')).toHaveValue('全部行业');
    expect(screen.getByLabelText('一级类目')).toHaveValue('全部一级类目');
    expect(screen.getByLabelText('二级类目')).toHaveValue('全部二级类目');
    expect(screen.getByLabelText('三级类目')).toHaveValue('全部三级类目');
    expect(screen.getByTestId('product.category.clear')).toBeDisabled();
    expect(screen.getByLabelText('行业').closest('.category-cascade-grid')).toContainElement(screen.getByTestId('product.category.clear'));
    const controls = screen.getByLabelText('行业').closest('.product-filter-controls');
    expect(controls).toContainElement(screen.getByTestId('product.filter.period'));
    expect(controls).toContainElement(screen.getByTestId('product.filter.leaderboard'));
    expect(controls).toContainElement(screen.getByTestId('product.filter.price'));
    expect(controls).toContainElement(screen.getByTestId('product.filter.search'));
  });

  it('scopes every level to its ancestors and forwards changes and clearing', () => {
    const props = { ...makeBaseProps(), categories, industry: '美妆', category: '面部护肤', subcategory: '防晒护理' };
    render(<ProductFilters {...props} />);

    expect(within(screen.getByLabelText('一级类目')).queryByText('厨房用品')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('二级类目')).queryByText('锅具餐具')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('三级类目')).queryByText('平底锅')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('行业'), { target: { value: '家居' } });
    fireEvent.change(screen.getByLabelText('一级类目'), { target: { value: '面部护肤' } });
    fireEvent.change(screen.getByLabelText('二级类目'), { target: { value: '防晒护理' } });
    fireEvent.change(screen.getByLabelText('三级类目'), { target: { value: '防晒霜' } });
    fireEvent.click(screen.getByTestId('product.category.clear'));
    expect(props.onIndustryChange).toHaveBeenCalledWith('家居');
    expect(props.onCategoryChange).toHaveBeenCalledWith('面部护肤');
    expect(props.onSubcategoryChange).toHaveBeenCalledWith('防晒护理');
    expect(props.onLeafCategoryChange).toHaveBeenCalledWith('防晒霜');
    expect(props.onClearCategory).toHaveBeenCalledOnce();
  });

  it('allows selecting categories without requiring an industry', () => {
    render(<ProductFilters {...makeBaseProps()} categories={categories} />);
    expect(within(screen.getByLabelText('一级类目')).getAllByRole('option')).toHaveLength(3);
    expect(within(screen.getByLabelText('二级类目')).getAllByRole('option')).toHaveLength(3);
    expect(within(screen.getByLabelText('三级类目')).getAllByRole('option')).toHaveLength(3);
  });

  it('supports catalogues whose roots start at the first category level', () => {
    render(<ProductFilters {...makeBaseProps()} categories={{ ...categories, industries: [], categories: categories.categories.map(({ parentId: _parentId, ...item }) => item) }} />);
    expect(screen.getByLabelText('行业')).toBeDisabled();
    expect(screen.getByLabelText('一级类目')).toBeEnabled();
    expect(screen.getByLabelText('三级类目')).toBeEnabled();
  });

  it('shows loading and errors with a retry action', () => {
    const onRetryCategories = vi.fn();
    const props = { ...makeBaseProps(), categories, onRetryCategories };
    const { rerender } = render(<ProductFilters {...props} categoriesLoading />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载类目');
    expect(screen.getByLabelText('三级类目')).toBeDisabled();

    rerender(<ProductFilters {...props} categoriesError="类目加载失败" />);
    expect(screen.getByRole('alert')).toHaveTextContent('类目加载失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetryCategories).toHaveBeenCalledOnce();
  });

  it('explains when the current catalogue does not contain third-level data', () => {
    render(<ProductFilters {...makeBaseProps()} categories={{ ...categories, leafCategories: [] }} />);
    expect(screen.getByLabelText('三级类目')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('当前商品数据未提供三级类目');
  });

  it('keeps the statistical and keyword filters working', () => {
    const props = makeBaseProps();
    render(<ProductFilters {...props} />);

    expect(screen.getByTestId('product.filter.period')).toHaveValue('近7天');
    expect(screen.getByTestId('product.filter.leaderboard')).toHaveValue('rank');
    expect(screen.getByTestId('product.filter.price')).toHaveValue('全部GMV');

    fireEvent.change(screen.getByTestId('product.filter.period'), { target: { value: '近30天' } });
    fireEvent.change(screen.getByTestId('product.filter.leaderboard'), { target: { value: 'gmv' } });
    fireEvent.change(screen.getByTestId('product.filter.price'), { target: { value: '200-500K' } });
    fireEvent.change(screen.getByTestId('product.filter.search'), { target: { value: '投影仪' } });

    expect(props.onPeriodChange).toHaveBeenCalledWith('近30天');
    expect(props.onLeaderboardChange).toHaveBeenCalledWith('gmv');
    expect(props.onPriceRangeChange).toHaveBeenCalledWith('200-500K');
    expect(props.onKeywordChange).toHaveBeenCalledWith('投影仪');
  });
});
