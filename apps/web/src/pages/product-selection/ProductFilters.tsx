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
    return allowedParentIds ? items.filter((item) => item.parentId && allowedParentIds.has(item.parentId)) : items;
  }

  const parent = parents?.find((item) => optionName(item) === parentName);
  if (!parent) return [];
  return items.filter((item) => item.parentId === parent.id);
}

function cardId(level: CategoryLevel, value: string) {
  return `product.category.card.${level}.${value.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')}`;
}

function CategoryCardGroup({
  level,
  value,
  options,
  disabled,
  onChange,
}: {
  level: CategoryLevel;
  value: string;
  options: ProductSelectionOption[] | undefined;
  disabled?: boolean;
  onChange(value: string): void;
}) {
  const meta = levelMeta[level];
  const allSelected = value === meta.all;
  const items = [{ id: `all-${level}`, name: meta.all, level }, ...(options ?? [])];
  const uniqueItems = items.filter((item, index) => items.findIndex((candidate) => candidate.name === item.name) === index);

  return <section className={`category-card-group category-card-group-${level}`} aria-labelledby={`category-group-${level}`}>
    <div className="category-group-heading">
      <div>
        <h4 id={`category-group-${level}`}><span className="category-level-icon">{meta.icon}</span>{meta.label}</h4>
        <small>{disabled ? `请先选择${level === 'category' ? '行业' : level === 'subcategory' ? '一级类目' : '二级类目'}` : `可选 ${Math.max(uniqueItems.length - 1, 0)} 项`}</small>
      </div>
      {allSelected && !disabled && <span className="category-selected-hint">当前未限定</span>}
    </div>
    <div className="category-card-grid">
      {uniqueItems.map((item) => {
        const selected = item.name === value || (allSelected && item.name === meta.all);
        return <button
          key={item.id}
          type="button"
          className={`category-option-card ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
          onClick={() => { if (!disabled) onChange(item.name); }}
          disabled={disabled}
          data-testid={cardId(level, item.name)}
          aria-pressed={selected}
        >
          <span className="category-option-icon">{item.name === meta.all ? '＋' : meta.icon}</span>
          <span className="category-option-body"><strong>{item.name}</strong><small>{item.count === undefined ? '可选类目' : `${item.count.toLocaleString()} 个商品`}</small></span>
          {selected && <span className="category-option-check">✓</span>}
        </button>;
      })}
      {!uniqueItems.length && <div className="category-empty">当前层级暂无可用类目</div>}
    </div>
  </section>;
}

function CategorySelectCompatibility({
  industry,
  category,
  subcategory,
  leafCategory,
  industryOptions,
  categoryOptions,
  subcategoryOptions,
  leafOptions,
  onIndustryChange,
  onCategoryChange,
  onSubcategoryChange,
  onLeafCategoryChange,
}: {
  industry: string;
  category: string;
  subcategory: string;
  leafCategory: string;
  industryOptions: string[];
  categoryOptions: string[];
  subcategoryOptions: string[];
  leafOptions: string[];
  onIndustryChange(value: string): void;
  onCategoryChange(value: string): void;
  onSubcategoryChange(value: string): void;
  onLeafCategoryChange(value: string): void;
}) {
  return <div className="category-select-compat" aria-hidden="false">
    <label>行业<select aria-label="行业" value={industry} onChange={(event) => onIndustryChange(event.target.value)} data-testid="product.industry.select">{industryOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>一级类目<select aria-label="一级类目" value={category} onChange={(event) => onCategoryChange(event.target.value)}>{categoryOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>二级类目<select aria-label="二级类目" value={subcategory} onChange={(event) => onSubcategoryChange(event.target.value)}>{subcategoryOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>三级类目<select aria-label="三级类目" value={leafCategory} onChange={(event) => onLeafCategoryChange(event.target.value)}>{leafOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
  </div>;
}

export function ProductFilters({
  industry, category, subcategory, leafCategory, period, leaderboard, priceRange, keyword, categories,
  onIndustryChange, onCategoryChange, onSubcategoryChange, onLeafCategoryChange, onPeriodChange,
  onLeaderboardChange, onPriceRangeChange, onKeywordChange, onClearCategory,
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
  const industryOptions = [levelMeta.industry.all, ...(industryApiOptions ?? []).map(optionName).filter((name) => name !== levelMeta.industry.all)];
  const categoryOptions = [levelMeta.category.all, ...(categoryApiOptions ?? []).map(optionName).filter((name) => name !== levelMeta.category.all)];
  const subcategoryOptions = [levelMeta.subcategory.all, ...(subcategoryApiOptions ?? []).map(optionName).filter((name) => name !== levelMeta.subcategory.all)];
  const leafOptions = [levelMeta.leaf.all, ...(leafApiOptions ?? []).map(optionName).filter((name) => name !== levelMeta.leaf.all)];
  const path = [industry, category, subcategory, leafCategory].filter((value) => !isAllValue(value)).join(' / ') || '全部类目';

  return <section className="card filter-card"><div className="card-body">
    <div className="filter-card-heading"><div><span className="eyebrow">类目筛选</span><h3>按层级选择商品</h3><p>点击卡片逐级筛选，当前选择会自动限定下一级类目范围</p></div><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear">清除类目</button></div>
    <div className="category-card-panel">
      <CategoryCardGroup level="industry" value={industry} options={industryApiOptions} onChange={onIndustryChange} />
      <CategoryCardGroup level="category" value={category} options={categoryApiOptions} disabled={isAllValue(industry)} onChange={onCategoryChange} />
      <CategoryCardGroup level="subcategory" value={subcategory} options={subcategoryApiOptions} disabled={isAllValue(category)} onChange={onSubcategoryChange} />
      <CategoryCardGroup level="leaf" value={leafCategory} options={leafApiOptions} disabled={isAllValue(subcategory)} onChange={onLeafCategoryChange} />
    </div>
    <CategorySelectCompatibility
      industry={industry} category={category} subcategory={subcategory} leafCategory={leafCategory}
      industryOptions={industryOptions} categoryOptions={categoryOptions} subcategoryOptions={subcategoryOptions} leafOptions={leafOptions}
      onIndustryChange={onIndustryChange} onCategoryChange={onCategoryChange} onSubcategoryChange={onSubcategoryChange} onLeafCategoryChange={onLeafCategoryChange}
    />
    <div className="filter-row">
      <label>统计周期<select value={period} onChange={(event) => onPeriodChange(event.target.value)}><option>近7天</option><option>近30天</option></select></label>
      <label>榜单类型<select value={leaderboard} onChange={(event) => onLeaderboardChange(event.target.value)} data-testid="product.filter.leaderboard"><option value="rank">综合评分榜</option><option value="settlement">结算榜</option><option value="gmv">GMV榜</option><option value="sales">销量榜</option><option value="growth">趋势榜</option></select></label>
      <label>GMV区间<select value={priceRange} onChange={(event) => onPriceRangeChange(event.target.value)} data-testid="product.filter.price"><option>全部GMV</option><option>0-50K</option><option>50-200K</option><option>200-500K</option><option>500K以上</option></select></label>
      <label className="search-field">搜索商品<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="输入关键词" data-testid="product.filter.search" /></label>
    </div>
    <div className="selected-path"><span>当前路径：{path}</span><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear.bottom">清除类目</button></div>
  </div></section>;
}
