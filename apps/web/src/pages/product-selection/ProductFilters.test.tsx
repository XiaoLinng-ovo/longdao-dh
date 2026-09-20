import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ProductSelectionCategories } from '../../features/workspace/types';
import { ProductFilters } from './ProductFilters';

const categories: ProductSelectionCategories = {
  industries: [
    { id: 'industry-office', name: '办公', level: 'industry' },
    { id: 'industry-beauty', name: '美妆', level: 'industry' },
  ],
  categories: [
    { id: 'category-office-device', name: '办公设备', level: 'category', parentId: 'industry-office' },
    { id: 'category-office-stationery', name: '办公文具', level: 'category', parentId: 'industry-office' },
    { id: 'category-beauty-care', name: '护肤', level: 'category', parentId: 'industry-beauty' },
  ],
  subcategories: [
    { id: 'subcategory-projector', name: '投影机', level: 'subcategory', parentId: 'category-office-device' },
    { id: 'subcategory-printer', name: '打印机', level: 'subcategory', parentId: 'category-office-device' },
    { id: 'subcategory-paper', name: '办公用纸', level: 'subcategory', parentId: 'category-office-stationery' },
    { id: 'subcategory-serum', name: '精华', level: 'subcategory', parentId: 'category-beauty-care' },
  ],
  leafCategories: [
    { id: 'leaf-projector', name: '家用投影仪', level: 'leaf', parentId: 'subcategory-projector' },
    { id: 'leaf-printer', name: '激光打印机', level: 'leaf', parentId: 'subcategory-printer' },
    { id: 'leaf-paper', name: '复印纸', level: 'leaf', parentId: 'subcategory-paper' },
    { id: 'leaf-serum', name: '保湿精华', level: 'leaf', parentId: 'subcategory-serum' },
  ],
  source: 'server',
};

const valuesOf = (label: string) => Array.from(within(screen.getByLabelText(label)).getAllByRole('option')).map((option) => option.textContent);

const baseProps = {
  industry: '全部行业',
  category: '全部一级类目',
  subcategory: '全部二级类目',
  leafCategory: '全部三级类目',
  period: '近7天',
  leaderboard: 'rank',
  priceRange: '全部GMV',
  keyword: '',
  categories,
  onIndustryChange: vi.fn(),
  onCategoryChange: vi.fn(),
  onSubcategoryChange: vi.fn(),
  onLeafCategoryChange: vi.fn(),
  onPeriodChange: vi.fn(),
  onLeaderboardChange: vi.fn(),
  onPriceRangeChange: vi.fn(),
  onKeywordChange: vi.fn(),
  onClearCategory: vi.fn(),
};

describe('ProductFilters', () => {
  it('在全部行业下只展示接口返回的完整类目范围', () => {
    render(<ProductFilters {...baseProps} />);

    expect(valuesOf('行业')).toEqual(['全部行业', '办公', '美妆']);
    expect(valuesOf('一级类目')).toEqual(['全部一级类目', '办公设备', '办公文具', '护肤']);
    expect(valuesOf('二级类目')).toEqual(['全部二级类目', '投影机', '打印机', '办公用纸', '精华']);
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪', '激光打印机', '复印纸', '保湿精华']);
    expect(valuesOf('一级类目')).not.toContain('面部护肤');
  });

  it('选择行业且保持全部一级类目时，只展示该行业的真实子类目', () => {
    const { rerender } = render(<ProductFilters {...baseProps} industry="办公" />);

    expect(valuesOf('一级类目')).toEqual(['全部一级类目', '办公设备', '办公文具']);
    expect(valuesOf('二级类目')).toEqual(['全部二级类目', '投影机', '打印机', '办公用纸']);
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪', '激光打印机', '复印纸']);

    rerender(<ProductFilters {...baseProps} industry="办公" category="办公设备" />);
    expect(valuesOf('二级类目')).toEqual(['全部二级类目', '投影机', '打印机']);
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪', '激光打印机']);
  });

  it('选择一级类目且保持全部二级类目时，三级类目只来自当前一级类目', () => {
    const { rerender } = render(<ProductFilters {...baseProps} industry="办公" category="办公设备" />);

    fireEvent.change(screen.getByLabelText('二级类目'), { target: { value: '投影机' } });
    expect(baseProps.onSubcategoryChange).toHaveBeenCalledWith('投影机');

    rerender(<ProductFilters {...baseProps} industry="办公" category="办公设备" subcategory="投影机" />);
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪']);
    expect(valuesOf('三级类目')).not.toContain('激光打印机');
    rerender(<ProductFilters {...baseProps} industry="办公" category="办公设备" subcategory="全部二级类目" />);
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪', '激光打印机']);
  });
});

  it('选择二级类目后三级类目保持当前父级范围，并通知四级联动变化', () => {
    const onLeafCategoryChange = vi.fn();
    const { rerender } = render(
      <ProductFilters {...baseProps} onLeafCategoryChange={onLeafCategoryChange} industry="办公" category="办公设备" subcategory="投影机" />,
    );

    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪']);
    fireEvent.change(screen.getByLabelText('三级类目'), { target: { value: '家用投影仪' } });
    expect(onLeafCategoryChange).toHaveBeenCalledWith('家用投影仪');

    rerender(
      <ProductFilters {...baseProps} onLeafCategoryChange={onLeafCategoryChange} industry="办公" category="办公设备" subcategory="投影机" leafCategory="家用投影仪" />,
    );
    expect(screen.getByLabelText('三级类目')).toHaveValue('家用投影仪');
  });

  it('通过类目卡片点击可以逐级选择行业、一级、二级和三级类目', () => {
    const onIndustryChange = vi.fn();
    const onCategoryChange = vi.fn();
    const onSubcategoryChange = vi.fn();
    const onLeafCategoryChange = vi.fn();
    const { rerender } = render(
      <ProductFilters
        {...baseProps}
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
      />,
    );

    fireEvent.click(screen.getByTestId('product.category.card.industry.办公'));
    expect(onIndustryChange).toHaveBeenCalledWith('办公');

    rerender(
      <ProductFilters
        {...baseProps}
        industry="办公"
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
      />,
    );
    fireEvent.click(screen.getByTestId('product.category.card.category.办公设备'));
    expect(onCategoryChange).toHaveBeenCalledWith('办公设备');

    rerender(
      <ProductFilters
        {...baseProps}
        industry="办公"
        category="办公设备"
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
      />,
    );
    fireEvent.click(screen.getByTestId('product.category.card.subcategory.投影机'));
    expect(onSubcategoryChange).toHaveBeenCalledWith('投影机');

    rerender(
      <ProductFilters
        {...baseProps}
        industry="办公"
        category="办公设备"
        subcategory="投影机"
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
      />,
    );
    fireEvent.click(screen.getByTestId('product.category.card.leaf.家用投影仪'));
    expect(onLeafCategoryChange).toHaveBeenCalledWith('家用投影仪');
  });

  it('可以通过选择“全部”逐级回退类目范围', () => {
    const onIndustryChange = vi.fn();
    const onCategoryChange = vi.fn();
    const onSubcategoryChange = vi.fn();
    const onLeafCategoryChange = vi.fn();
    const { rerender } = render(
      <ProductFilters
        {...baseProps}
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
        industry="办公"
        category="办公设备"
        subcategory="投影机"
        leafCategory="家用投影仪"
      />,
    );

    fireEvent.click(screen.getByTestId('product.category.card.leaf.全部三级类目'));
    expect(onLeafCategoryChange).toHaveBeenCalledWith('全部三级类目');

    rerender(
      <ProductFilters
        {...baseProps}
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
        industry="办公"
        category="办公设备"
        subcategory="投影机"
        leafCategory="全部三级类目"
      />,
    );
    fireEvent.click(screen.getByTestId('product.category.card.subcategory.全部二级类目'));
    expect(onSubcategoryChange).toHaveBeenCalledWith('全部二级类目');

    rerender(
      <ProductFilters
        {...baseProps}
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
        industry="办公"
        category="办公设备"
        subcategory="全部二级类目"
        leafCategory="全部三级类目"
      />,
    );
    expect(valuesOf('三级类目')).toEqual(['全部三级类目', '家用投影仪', '激光打印机']);

    fireEvent.click(screen.getByTestId('product.category.card.category.全部一级类目'));
    expect(onCategoryChange).toHaveBeenCalledWith('全部一级类目');

    rerender(
      <ProductFilters
        {...baseProps}
        onIndustryChange={onIndustryChange}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
        onLeafCategoryChange={onLeafCategoryChange}
        industry="办公"
        category="全部一级类目"
        subcategory="全部二级类目"
        leafCategory="全部三级类目"
      />,
    );
    expect(valuesOf('二级类目')).toEqual(['全部二级类目', '投影机', '打印机', '办公用纸']);

    fireEvent.click(screen.getByTestId('product.category.card.industry.全部行业'));
    expect(onIndustryChange).toHaveBeenCalledWith('全部行业');
  });

  it('GMV 区间筛选只通过受控回调提交真实选项', () => {
    render(<ProductFilters {...baseProps} />);

    expect(valuesOf('GMV区间')).toEqual(['全部GMV', '0-50K', '50-200K', '200-500K', '500K以上']);
    fireEvent.change(screen.getByLabelText('GMV区间'), { target: { value: '200-500K' } });
    expect(baseProps.onPriceRangeChange).toHaveBeenCalledWith('200-500K');
  });
