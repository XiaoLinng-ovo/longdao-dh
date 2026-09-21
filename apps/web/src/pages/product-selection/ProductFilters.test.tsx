import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { ProductSelectionCategories } from '../../features/workspace/types';
import { ProductFilters } from './ProductFilters';

const categories: ProductSelectionCategories = {
  industries: [
    { id: 'industry-office', name: '办公', level: 'industry', count: 560 },
    { id: 'industry-beauty', name: '美妆', level: 'industry' },
  ],
  categories: [
    { id: 'category-office-device', name: '办公设备', level: 'category', parentId: 'industry-office', count: 640 },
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

const makeBaseProps = () => ({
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
});

const optionsOf = (testId: string) =>
  Array.from(screen.getByTestId(testId).querySelectorAll('option')).map((option) => option.textContent);

describe('ProductFilters', () => {
  it('在一个紧凑级联模块中展示完整类目范围', () => {
    render(<ProductFilters {...makeBaseProps()} />);

    expect(optionsOf('product.category.select.industry')).toEqual(['全部行业', '办公', '美妆']);
    expect(optionsOf('product.category.select.category')).toEqual(['全部一级类目', '办公设备', '办公文具', '护肤']);
    expect(optionsOf('product.category.select.subcategory')).toEqual(['全部二级类目', '投影机', '打印机', '办公用纸', '精华']);
    expect(optionsOf('product.category.select.leaf')).toEqual(['全部三级类目', '家用投影仪', '激光打印机', '复印纸', '保湿精华']);
    expect(optionsOf('product.category.select.industry').every((option) => !option?.includes('个商品'))).toBe(true);
    expect(screen.queryByTestId('product.category-group.card.3')).not.toBeInTheDocument();
  });

  it('选择行业后会自动收窄下一级及后续可用范围', () => {
    render(<ProductFilters {...makeBaseProps()} industry="办公" />);

    expect(optionsOf('product.category.select.category')).toEqual(['全部一级类目', '办公设备', '办公文具']);
    expect(optionsOf('product.category.select.subcategory')).toEqual(['全部二级类目', '投影机', '打印机', '办公用纸']);
    expect(optionsOf('product.category.select.leaf')).toEqual(['全部三级类目', '家用投影仪', '激光打印机', '复印纸']);
  });

  it('选择一级和二级类目后继续按父级过滤', () => {
    render(<ProductFilters {...makeBaseProps()} industry="办公" category="办公设备" subcategory="投影机" />);

    expect(optionsOf('product.category.select.subcategory')).toEqual(['全部二级类目', '投影机', '打印机']);
    expect(optionsOf('product.category.select.leaf')).toEqual(['全部三级类目', '家用投影仪']);
    expect(screen.getByTestId('product.category.select.leaf')).toHaveValue('全部三级类目');
  });

  it('支持选到任意层级停止，并通知对应的回调', () => {
    const props = makeBaseProps();
    render(<ProductFilters {...props} />);

    fireEvent.change(screen.getByTestId('product.category.select.industry'), { target: { value: '办公' } });
    fireEvent.change(screen.getByTestId('product.category.select.category'), { target: { value: '办公设备' } });
    fireEvent.change(screen.getByTestId('product.category.select.subcategory'), { target: { value: '投影机' } });
    fireEvent.change(screen.getByTestId('product.category.select.leaf'), { target: { value: '家用投影仪' } });

    expect(props.onIndustryChange).toHaveBeenCalledWith('办公');
    expect(props.onCategoryChange).toHaveBeenCalledWith('办公设备');
    expect(props.onSubcategoryChange).toHaveBeenCalledWith('投影机');
    expect(props.onLeafCategoryChange).toHaveBeenCalledWith('家用投影仪');
  });

  it('可通过每一级的“全部”选项逐级回退范围', () => {
    const props = makeBaseProps();
    render(
      <ProductFilters
        {...props}
        industry="办公"
        category="办公设备"
        subcategory="投影机"
        leafCategory="家用投影仪"
      />,
    );

    fireEvent.change(screen.getByTestId('product.category.select.leaf'), { target: { value: '全部三级类目' } });
    fireEvent.change(screen.getByTestId('product.category.select.subcategory'), { target: { value: '全部二级类目' } });
    fireEvent.change(screen.getByTestId('product.category.select.category'), { target: { value: '全部一级类目' } });
    fireEvent.change(screen.getByTestId('product.category.select.industry'), { target: { value: '全部行业' } });

    expect(props.onLeafCategoryChange).toHaveBeenCalledWith('全部三级类目');
    expect(props.onSubcategoryChange).toHaveBeenCalledWith('全部二级类目');
    expect(props.onCategoryChange).toHaveBeenCalledWith('全部一级类目');
    expect(props.onIndustryChange).toHaveBeenCalledWith('全部行业');
  });

  it('受控更新时能完成逐级选择，并支持清除类目', () => {
    const props = makeBaseProps();

    function Harness() {
      const [selection, setSelection] = useState({
        industry: '全部行业',
        category: '全部一级类目',
        subcategory: '全部二级类目',
        leafCategory: '全部三级类目',
      });
      return (
        <ProductFilters
          {...props}
          {...selection}
          onIndustryChange={(value) => {
            props.onIndustryChange(value);
            setSelection({ industry: value, category: '全部一级类目', subcategory: '全部二级类目', leafCategory: '全部三级类目' });
          }}
          onCategoryChange={(value) => {
            props.onCategoryChange(value);
            setSelection((current) => ({ ...current, category: value, subcategory: '全部二级类目', leafCategory: '全部三级类目' }));
          }}
          onSubcategoryChange={(value) => {
            props.onSubcategoryChange(value);
            setSelection((current) => ({ ...current, subcategory: value, leafCategory: '全部三级类目' }));
          }}
          onLeafCategoryChange={(value) => {
            props.onLeafCategoryChange(value);
            setSelection((current) => ({ ...current, leafCategory: value }));
          }}
          onClearCategory={() => {
            props.onClearCategory();
            setSelection({ industry: '全部行业', category: '全部一级类目', subcategory: '全部二级类目', leafCategory: '全部三级类目' });
          }}
        />
      );
    }

    render(<Harness />);
    fireEvent.change(screen.getByTestId('product.category.select.industry'), { target: { value: '办公' } });
    fireEvent.change(screen.getByTestId('product.category.select.category'), { target: { value: '办公设备' } });
    fireEvent.change(screen.getByTestId('product.category.select.subcategory'), { target: { value: '投影机' } });
    fireEvent.change(screen.getByTestId('product.category.select.leaf'), { target: { value: '家用投影仪' } });

    expect(screen.getByText('当前路径：办公 / 办公设备 / 投影机 / 家用投影仪')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('product.category.clear'));
    expect(props.onClearCategory).toHaveBeenCalledOnce();
    expect(screen.getByTestId('product.category.select.industry')).toHaveValue('全部行业');
    expect(screen.getByText('当前路径：全部类目')).toBeInTheDocument();
  });

  it('统计周期、榜单类型和 GMV 区间使用紧凑下拉框', () => {
    const props = makeBaseProps();
    render(<ProductFilters {...props} />);

    expect(optionsOf('product.filter.period')).toEqual(['近7天', '近30天']);
    expect(optionsOf('product.filter.leaderboard')).toEqual(['综合评分榜', '结算榜', 'GMV榜', '销量榜', '趋势榜']);
    expect(optionsOf('product.filter.price')).toEqual(['全部GMV', '0-50K', '50-200K', '200-500K', '500K以上']);
    expect(screen.getByTestId('product.filter.period')).toHaveValue('近7天');
    expect(screen.getByTestId('product.filter.leaderboard')).toHaveValue('rank');
    expect(screen.getByTestId('product.filter.price')).toHaveValue('全部GMV');

    fireEvent.change(screen.getByTestId('product.filter.period'), { target: { value: '近30天' } });
    fireEvent.change(screen.getByTestId('product.filter.leaderboard'), { target: { value: 'gmv' } });
    fireEvent.change(screen.getByTestId('product.filter.price'), { target: { value: '200-500K' } });

    expect(props.onPeriodChange).toHaveBeenCalledWith('近30天');
    expect(props.onLeaderboardChange).toHaveBeenCalledWith('gmv');
    expect(props.onPriceRangeChange).toHaveBeenCalledWith('200-500K');
  });
});
