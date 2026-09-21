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

const optionName = (item: ProductSelectionOption) => item.name.trim();
const isAllValue = (value: string) => value.startsWith('全部');

const levelMeta = {
  industry: { label: '行业', all: '全部行业', icon: '▦' },
  category: { label: '一级类目', all: '全部一级类目', icon: '◈' },
  subcategory: { label: '二级类目', all: '全部二级类目', icon: '◇' },
  leaf: { label: '三级类目', all: '全部三级类目', icon: '◆' },
} as const;

type CategoryLevel = keyof typeof levelMeta;

/** 根据接口返回的 parentId 建立当前父级范围，避免跨行业混入下级类目。 */
function scopedOptions(
  items: ProductSelectionOption[] | undefined,
  parentName: string,
  parents: ProductSelectionOption[] | undefined,
  allowedParentIds?: ReadonlySet<string>,
): ProductSelectionOption[] | undefined {
  if (!items) return undefined;
  const withParentMetadata = items.some((item) => Boolean(item.parentId));
  if (!withParentMetadata) return items;

  if (isAllValue(parentName)) {
    return allowedParentIds
      ? items.filter((item) => item.parentId && allowedParentIds.has(item.parentId))
      : items;
  }

  // 接口可能返回“名称作为当前值、ID 作为 parentId”，也可能返回 ID 作为当前值。
  // 两种形式都兼容，避免选择“家具”后因名称/ID不一致而把真实一级类目过滤为空。
  const parent = parents?.find((item) => optionName(item) === parentName || item.id === parentName);
  if (!parent) return [];
  const parentIds = new Set([parent.id, parentName]);
  return items.filter((item) => item.parentId && parentIds.has(item.parentId));
}

type FilterChoiceOption = { value: string; label: string };

function SelectFilter({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  options: FilterChoiceOption[];
  onChange(value: string): void;
  testId: string;
}) {
  return <label className="filter-select-field">
    <span>{label}</span>
    <select className="ui-select" value={value} onChange={(event) => onChange(event.target.value)} data-testid={testId}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

function CategorySelect({
  level,
  value,
  options,
  loading,
  onChange,
}: {
  level: CategoryLevel;
  value: string;
  options: ProductSelectionOption[] | undefined;
  loading?: boolean;
  onChange(value: string): void;
}) {
  const meta = levelMeta[level];
  const uniqueOptions = (options ?? []).filter((item, index, items) => items.findIndex((candidate) => optionName(candidate) === optionName(item)) === index);

  return <label className="category-cascade-field">
    <span className="category-cascade-label"><i>{meta.icon}</i>{meta.label}</span>
    <select
      className="ui-select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-testid={`product.category.select.${level}`}
      aria-label={meta.label}
    >
      <option value={meta.all}>{meta.all}</option>
      {uniqueOptions.map((item) => <option key={item.id} value={optionName(item)}>{optionName(item)}</option>)}
    </select>
    {loading && <small>同步中…</small>}
  </label>;
}

function CategoryCascade({
  industry,
  category,
  subcategory,
  leafCategory,
  industryOptions,
  categoryOptions,
  subcategoryOptions,
  leafOptions,
  loading,
  onIndustryChange,
  onCategoryChange,
  onSubcategoryChange,
  onLeafCategoryChange,
}: {
  industry: string;
  category: string;
  subcategory: string;
  leafCategory: string;
  industryOptions?: ProductSelectionOption[];
  categoryOptions?: ProductSelectionOption[];
  subcategoryOptions?: ProductSelectionOption[];
  leafOptions?: ProductSelectionOption[];
  loading?: boolean;
  onIndustryChange(value: string): void;
  onCategoryChange(value: string): void;
  onSubcategoryChange(value: string): void;
  onLeafCategoryChange(value: string): void;
}) {
  const path = [industry, category, subcategory, leafCategory].filter((value) => !isAllValue(value));
  return <section className="category-cascade" aria-labelledby="category-cascade-heading">
    <div className="category-cascade-heading">
      <div>
        <span className="eyebrow">类目路径</span>
        <h3 id="category-cascade-heading">逐级选择商品类目</h3>
      </div>
      <span className="category-cascade-current">{path.length ? path.join(' / ') : '全部类目'}</span>
    </div>
    <div className="category-cascade-grid">
      <CategorySelect level="industry" value={industry} options={industryOptions} loading={loading} onChange={onIndustryChange} />
      <CategorySelect level="category" value={category} options={categoryOptions} loading={loading} onChange={onCategoryChange} />
      <CategorySelect level="subcategory" value={subcategory} options={subcategoryOptions} loading={loading} onChange={onSubcategoryChange} />
      <CategorySelect level="leaf" value={leafCategory} options={leafOptions} loading={loading} onChange={onLeafCategoryChange} />
    </div>
  </section>;
}

export function ProductFilters({
  industry, category, subcategory, leafCategory, period, leaderboard, priceRange, keyword, categories,
  onIndustryChange, onCategoryChange, onSubcategoryChange, onLeafCategoryChange, onPeriodChange,
  onLeaderboardChange, onPriceRangeChange, onKeywordChange, onClearCategory,
  categoriesLoading = false, categoriesError = '', onRetryCategories,
}: ProductFiltersProps) {
  const industryApiOptions = categories?.industries;
  const categoryApiOptions = scopedOptions(categories?.categories, industry, categories?.industries);
  const categoryIds = new Set((categoryApiOptions ?? []).map((item) => item.id));
  const subcategoryApiOptions = scopedOptions(
    categories?.subcategories,
    category,
    categories?.categories,
    isAllValue(category) && !isAllValue(industry) ? categoryIds : undefined,
  );
  const subcategoryIds = new Set((subcategoryApiOptions ?? []).map((item) => item.id));
  const leafApiOptions = scopedOptions(
    categories?.leafCategories,
    subcategory,
    categories?.subcategories,
    isAllValue(subcategory) && (!isAllValue(category) || !isAllValue(industry)) ? subcategoryIds : undefined,
  );
  const path = [industry, category, subcategory, leafCategory].filter((value) => !isAllValue(value)).join(' / ') || '全部类目';

  return <section className="card filter-card"><div className="card-body">
    <div className="filter-card-heading"><div><span className="eyebrow">类目筛选</span><h3>按层级选择商品</h3></div><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear">清除类目</button></div>
    {categoriesError && <div className="category-load-error" role="alert"><span>{categoriesError}</span>{onRetryCategories && <button type="button" className="link-button" onClick={onRetryCategories}>重新加载</button>}</div>}
    <CategoryCascade
      industry={industry}
      category={category}
      subcategory={subcategory}
      leafCategory={leafCategory}
      industryOptions={industryApiOptions}
      categoryOptions={categoryApiOptions}
      subcategoryOptions={subcategoryApiOptions}
      leafOptions={leafApiOptions}
      loading={categoriesLoading && !categoriesError}
      onIndustryChange={onIndustryChange}
      onCategoryChange={onCategoryChange}
      onSubcategoryChange={onSubcategoryChange}
      onLeafCategoryChange={onLeafCategoryChange}
    />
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
    <div className="selected-path"><span>当前路径：{path}</span><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear.bottom">清除类目</button></div>
  </div></section>;
}
