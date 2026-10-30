import { OperationProgress } from '../../components/OperationProgress';
import { RotateCcw } from 'lucide-react';
import type { ProductSelectionCategories, ProductSelectionOption } from '../../features/workspace/types';

interface ProductFiltersProps {
  industry: string;
  category: string;
  subcategory: string;
  leafCategory: string;
  period: string;
  leaderboard: string;
  priceRange: string;
  keyword: string;
  categories?: ProductSelectionCategories;
  categoriesLoading?: boolean;
  categoriesError?: string;
  onRetryCategories?(): void;
  onIndustryChange(industry: string): void;
  onCategoryChange(category: string): void;
  onSubcategoryChange(subcategory: string): void;
  onLeafCategoryChange(leafCategory: string): void;
  onPeriodChange(period: string): void;
  onLeaderboardChange(leaderboard: string): void;
  onPriceRangeChange(priceRange: string): void;
  onKeywordChange(keyword: string): void;
  onClearCategory(): void;
}

type FilterChoiceOption = { value: string; label: string };

function SelectFilter({
  label,
  value,
  options,
  onChange,
  testId,
  disabled = false,
}: {
  label: string;
  value: string;
  options: FilterChoiceOption[];
  onChange(value: string): void;
  testId: string;
  disabled?: boolean;
}) {
  return <label className="filter-select-field">
    <span>{label}</span>
    <select className="ui-select" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} data-testid={testId}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

function childOptions(items: ProductSelectionOption[], parents: ProductSelectionOption[], selection: string) {
  const selected = selection && !selection.startsWith('全部');
  const parentIds = new Set(parents.filter((item) => !selected || item.name === selection || item.id === selection).map((item) => item.id));
  return items.filter((item) => !item.parentId || parentIds.has(item.parentId));
}

function categoryChoices(items: ProductSelectionOption[], placeholder: string, value: string): FilterChoiceOption[] {
  const names = new Set(items.map((item) => item.name));
  // Keep a restored draft visible while its category data is loading or unavailable.
  if (value && !value.startsWith('全部')) names.add(value);
  return [{ value: placeholder, label: placeholder }, ...Array.from(names, (name) => ({ value: name, label: name }))];
}

export function ProductFilters({
  industry, category, subcategory, leafCategory, categories, categoriesLoading, categoriesError,
  onIndustryChange, onCategoryChange, onSubcategoryChange, onLeafCategoryChange, onClearCategory, onRetryCategories,
  period, leaderboard, priceRange, keyword,
  onPeriodChange, onLeaderboardChange, onPriceRangeChange, onKeywordChange,
}: ProductFiltersProps) {
  const industries = categories?.industries ?? [];
  const categoryOptions = childOptions(categories?.categories ?? [], industries, industry);
  const subcategoryOptions = childOptions(categories?.subcategories ?? [], categoryOptions, category);
  const leafOptions = childOptions(categories?.leafCategories ?? [], subcategoryOptions, subcategory);
  const hasSelection = [industry, category, subcategory, leafCategory].some((value) => value && !value.startsWith('全部'));

  return <section className="card filter-card"><div className="card-body">
    <section className="category-cascade" aria-label="类目筛选" aria-busy={categoriesLoading}>
      <div className="category-cascade-heading">
        <h3>类目筛选</h3>
        <button type="button" className="btn outline" title="清空类目" aria-label="清空类目" disabled={!hasSelection} onClick={onClearCategory} data-testid="product.category.clear"><RotateCcw size={14} />清空类目</button>
      </div>
      <div className="category-cascade-grid">
        <SelectFilter label="行业" value={industry} options={categoryChoices(industries, '全部行业', industry)} onChange={onIndustryChange} testId="product.category.select.industry" disabled={categoriesLoading || !industries.length} />
        <SelectFilter label="一级类目" value={category} options={categoryChoices(categoryOptions, '全部一级类目', category)} onChange={onCategoryChange} testId="product.category.select.category" disabled={categoriesLoading || !categoryOptions.length} />
        <SelectFilter label="二级类目" value={subcategory} options={categoryChoices(subcategoryOptions, '全部二级类目', subcategory)} onChange={onSubcategoryChange} testId="product.category.select.subcategory" disabled={categoriesLoading || !subcategoryOptions.length} />
        <SelectFilter label="三级类目" value={leafCategory} options={categoryChoices(leafOptions, '全部三级类目', leafCategory)} onChange={onLeafCategoryChange} testId="product.category.select.leaf" disabled={categoriesLoading || !leafOptions.length} />
      </div>
      {categoriesLoading && <OperationProgress title="正在加载类目…" />}
      {categoriesError && <div className="inline-actions" role="alert"><span>{categoriesError}</span>{onRetryCategories && <button type="button" className="btn outline" onClick={onRetryCategories}>重试</button>}</div>}
      {!categoriesLoading && !categoriesError && categories && !categories.leafCategories.length && (categoryOptions.length > 0 || subcategoryOptions.length > 0) && <p className="category-hint" role="status">当前商品数据未提供三级类目</p>}
      {!categoriesLoading && !categoriesError && !industries.length && !categoryOptions.length && !subcategoryOptions.length && !leafOptions.length && <p className="category-hint" role="status">暂无可用类目</p>}
    </section>
    <section className="filter-row" aria-label="商品筛选条件">
      <SelectFilter label="统计周期" value={period} options={[{ value: '近7天', label: '近7天' }, { value: '近30天', label: '近30天' }]} onChange={onPeriodChange} testId="product.filter.period" />
      <SelectFilter label="榜单类型" value={leaderboard} options={[
        { value: 'rank', label: '综合评分榜' },
        { value: 'settlement', label: '结算榜' },
        { value: 'gmv', label: 'GMV榜' },
        { value: 'sales', label: '销量榜' },
        { value: 'growth', label: '趋势榜' },
      ]} onChange={onLeaderboardChange} testId="product.filter.leaderboard" />
      <SelectFilter label="GMV区间" value={priceRange} options={[
        { value: '全部GMV', label: '全部GMV' },
        { value: '0-50K', label: '0-50K' },
        { value: '50-200K', label: '50-200K' },
        { value: '200-500K', label: '200-500K' },
        { value: '500K以上', label: '500K以上' },
      ]} onChange={onPriceRangeChange} testId="product.filter.price" />
      <label className="search-field">搜索商品<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="输入关键词" data-testid="product.filter.search" /></label>
    </section>
  </div></section>;
}
