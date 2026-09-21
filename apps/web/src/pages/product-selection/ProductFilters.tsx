import { useState } from 'react';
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

function cardId(level: CategoryLevel, value: string) {
  return `product.category.card.${level}.${value.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')}`;
}

const MAX_VISIBLE_CATEGORY_OPTIONS = 20;

/**
 * 淘宝分类组快捷入口：分类组只负责快速定位行业，真正的筛选仍由下面的四级类目卡片完成。
 * 这样既保留设计稿中的分类组入口，也不会把多个行业错误合并成一个后端筛选值。
 */
const TAOBAO_CATEGORY_GROUPS = [
  { name: '电脑 / 配件 / 办公 / 文具', items: ['电脑', '配件', '办公', '文具'] },
  { name: '工业品 / 商业 / 农业 / 定制', items: ['工业品', '商业', '农业', '定制'] },
  { name: '家电 / 手机 / 通信 / 数码', items: ['家电', '手机', '通信', '数码'] },
  { name: '家具 / 家装 / 家居 / 厨具', items: ['家具', '家装', '家居', '厨具'] },
  { name: '女装 / 男装 / 内衣 / 配饰', items: ['女装', '男装', '内衣', '配饰'] },
  { name: '美妆 / 个护 / 娱乐 / 图书', items: ['美妆', '个护', '娱乐', '图书'] },
  { name: '食品 / 鲜花 / 酒水 / 健康', items: ['食品', '鲜花', '酒水', '健康'] },
  { name: '母婴 / 童装 / 玩具 / 宠物', items: ['母婴', '童装', '玩具', '宠物'] },
  { name: '女鞋 / 男鞋 / 运动 / 户外', items: ['女鞋', '男鞋', '运动', '户外'] },
  { name: '汽车 / 珠宝 / 文玩 / 箱包', items: ['汽车', '珠宝', '文玩', '箱包'] },
] as const;

const INDUSTRY_ALIASES: Record<string, string[]> = {
  电脑: ['数码'], 配件: ['数码'], 办公: ['办公文教'], 文具: ['办公文教'],
  工业品: ['工业品'], 商业: ['办公文教'], 农业: ['鲜花园艺'], 定制: ['家装建材'],
  家电: ['家电'], 手机: ['数码'], 通信: ['数码'], 家具: ['家居'], 家装: ['家装建材'], 家居: ['家居'], 厨具: ['家居'],
  女装: ['服饰'], 男装: ['服饰'], 内衣: ['服饰'], 配饰: ['服饰'],
  美妆: ['美妆'], 个护: ['个护'], 娱乐: ['数码'], 图书: ['办公文教'],
  食品: ['食品'], 鲜花: ['鲜花园艺'], 酒水: ['酒水饮料'], 健康: ['健康保健'],
  母婴: ['母婴'], 童装: ['服饰'], 玩具: ['母婴'], 宠物: ['宠物用品'],
  女鞋: ['箱包鞋靴'], 男鞋: ['箱包鞋靴'], 运动: ['运动户外'], 户外: ['运动户外'],
  汽车: ['汽车用品'], 珠宝: ['珠宝文玩'], 文玩: ['珠宝文玩'], 箱包: ['箱包鞋靴'],
};

function CategoryGroupCards({ industry, industries, onIndustryChange }: { industry: string; industries?: ProductSelectionOption[]; onIndustryChange(value: string): void }) {
  const resolveIndustry = (value: string) => {
    const candidates = [value, ...(INDUSTRY_ALIASES[value] ?? [])];
    return industries?.find((item) => candidates.some((candidate) => optionName(item) === candidate || item.id === candidate));
  };
  const selectedGroup = TAOBAO_CATEGORY_GROUPS.find((group) => group.items.some((item) => {
    const resolved = resolveIndustry(item);
    return industry === item || (resolved && (resolved.name === industry || resolved.id === industry));
  }));
  const selectedPath = selectedGroup ? selectedGroup.name : '全部行业';

  return <section className="category-group-shortcuts" aria-labelledby="taobao-category-groups-heading">
    <div className="category-shortcut-heading">
      <div>
        <span className="eyebrow">淘宝分类组</span>
        <h3 id="taobao-category-groups-heading">当前淘宝分类组：{selectedPath}</h3>
        <p>先从分类组快速定位行业，再通过下方多级类目卡片继续细分</p>
      </div>
      {selectedGroup && <span className="category-group-current">已定位 {selectedGroup.items.length} 个行业</span>}
    </div>
    <div className="category-group-shortcut-grid">
      {TAOBAO_CATEGORY_GROUPS.map((group, groupIndex) => {
        const selected = group.items.some((item) => {
          const resolved = resolveIndustry(item);
          return industry === item || resolved?.name === industry || resolved?.id === industry;
        });
        return <div key={group.name} className={`category-group-shortcut-card ${selected ? 'selected' : ''}`} data-testid={`product.category-group.card.${groupIndex}`}>
          <div className="category-group-shortcut-icon">▦</div>
          <div className="category-group-shortcut-content">
            <strong>{group.name}</strong>
            <div className="category-group-industry-list">
              {group.items.map((item) => <button
                key={item}
                type="button"
                className={`category-group-industry-button ${industry === item || resolveIndustry(item)?.name === industry || resolveIndustry(item)?.id === industry ? 'selected' : ''}`}
                onClick={() => onIndustryChange(resolveIndustry(item)?.name ?? item)}
                aria-pressed={industry === item || resolveIndustry(item)?.name === industry || resolveIndustry(item)?.id === industry}
                data-testid={`product.category-group.industry.${item}`}
              >{item}</button>)}
            </div>
          </div>
          {selected && <span className="category-group-shortcut-check">✓</span>}
        </div>;
      })}
    </div>
  </section>;
}


type FilterChoiceOption = { value: string; label: string };

function filterCardId(prefix: string, value: string) {
  return `product.filter.${prefix}.${value.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')}`;
}

function FilterChoiceCards({
  label,
  value,
  options,
  onChange,
  testIdPrefix,
}: {
  label: string;
  value: string;
  options: FilterChoiceOption[];
  onChange(value: string): void;
  testIdPrefix: string;
}) {
  return <section className="category-card-group filter-choice-group" style={{ flex: '1 1 180px', minWidth: 180 }} aria-labelledby={`filter-choice-${testIdPrefix}`}>
    <div className="category-group-heading">
      <div>
        <h4 id={`filter-choice-${testIdPrefix}`}><span className="category-level-icon">◆</span>{label}</h4>
        <small>点击卡片选择</small>
      </div>
    </div>
    <div className="category-card-grid">
      {options.map((option) => {
        const selected = option.value === value;
        return <button
          key={option.value}
          type="button"
          className={`category-option-card ${selected ? 'selected' : ''}`}
          onClick={() => onChange(option.value)}
          data-testid={filterCardId(testIdPrefix, option.value)}
          aria-pressed={selected}
        >
          <span className="category-option-icon">{selected ? '✓' : '○'}</span>
          <span className="category-option-body"><strong>{option.label}</strong><small>{selected ? '当前选择' : '点击选择'}</small></span>
          {selected && <span className="category-option-check">✓</span>}
        </button>;
      })}
    </div>
    <select
      className="selection-card-compat"
      aria-label={`${label}兼容选择器`}
      data-testid={`product.filter.${testIdPrefix}`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </section>;
}

function CategoryCardGroup({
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
  const [expanded, setExpanded] = useState(false);
  const allSelected = value === meta.all;
  const items = [{ id: `all-${level}`, name: meta.all, level }, ...(options ?? [])];
  const uniqueItems = items.filter((item, index) => items.findIndex((candidate) => candidate.name === item.name) === index);
  const categoryItems = uniqueItems.filter((item) => item.name !== meta.all);
  const selectedItem = categoryItems.find((item) => item.name === value);
  const visibleCategoryItems = expanded
    ? categoryItems
    : categoryItems.slice(0, MAX_VISIBLE_CATEGORY_OPTIONS);
  const visibleItems = [
    uniqueItems.find((item) => item.name === meta.all) ?? { id: `all-${level}`, name: meta.all, level },
    ...visibleCategoryItems,
    ...(selectedItem && !visibleCategoryItems.some((item) => item.name === selectedItem.name) ? [selectedItem] : []),
  ];

  return <section className={`category-card-group category-card-group-${level}`} aria-labelledby={`category-group-${level}`}>
    <div className="category-group-heading">
      <div>
        <h4 id={`category-group-${level}`}><span className="category-level-icon">{meta.icon}</span>{meta.label}</h4>
        <small>{loading ? '正在加载类目…' : `可选 ${categoryItems.length} 项`}</small>
      </div>
      {allSelected && <span className="category-selected-hint">当前未限定</span>}
    </div>
    <div className="category-card-grid">
        {visibleItems.map((item) => {
          const selected = item.name === value || (allSelected && item.name === meta.all);
          return <button
            key={item.id}
            type="button"
            className={`category-option-card ${selected ? 'selected' : ''}`}
            onClick={() => onChange(item.name)}
            data-testid={cardId(level, item.name)}
            aria-pressed={selected}
          >
            <span className="category-option-icon">{item.name === meta.all ? '＋' : meta.icon}</span>
            <span className="category-option-body"><strong>{item.name}</strong><small>{item.count === undefined ? '可选类目' : `${item.count.toLocaleString()} 个商品`}</small></span>
            {selected && <span className="category-option-check">✓</span>}
          </button>;
        })}
        {!categoryItems.length && <div className="category-empty">当前层级暂无可用类目</div>}
    </div>
    {loading && <div className="category-sync-status" role="status">正在同步当前层级类目，现有卡片仍可继续选择</div>}
    {categoryItems.length > MAX_VISIBLE_CATEGORY_OPTIONS && <button
        type="button"
        className="category-expand-button"
        data-testid={`product.category.expand.${level}`}
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? '收起类目' : `展开更多（${categoryItems.length - MAX_VISIBLE_CATEGORY_OPTIONS}）`}
    </button>}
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
    <div className="filter-card-heading"><div><span className="eyebrow">类目筛选</span><h3>按层级选择商品</h3><p>点击卡片逐级筛选，当前选择会自动限定下一级类目范围</p></div><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear">清除类目</button></div>
    {categoriesError && <div className="category-load-error" role="alert"><span>{categoriesError}</span>{onRetryCategories && <button type="button" className="link-button" onClick={onRetryCategories}>重新加载</button>}</div>}
    <div className="category-card-panel">
      <CategoryCardGroup level="industry" value={industry} options={industryApiOptions} loading={categoriesLoading && !categoriesError} onChange={onIndustryChange} />
      <CategoryCardGroup level="category" value={category} options={categoryApiOptions} loading={categoriesLoading && !categoriesError} onChange={onCategoryChange} />
      <CategoryCardGroup level="subcategory" value={subcategory} options={subcategoryApiOptions} loading={categoriesLoading && !categoriesError} onChange={onSubcategoryChange} />
      <CategoryCardGroup level="leaf" value={leafCategory} options={leafApiOptions} loading={categoriesLoading && !categoriesError} onChange={onLeafCategoryChange} />
    </div>
    <CategoryGroupCards industry={industry} industries={industryApiOptions} onIndustryChange={onIndustryChange} />
    <div className="filter-row">
      <FilterChoiceCards
        label="统计周期"
        value={period}
        options={[{ value: '近7天', label: '近7天' }, { value: '近30天', label: '近30天' }]}
        onChange={onPeriodChange}
        testIdPrefix="period"
      />
      <FilterChoiceCards
        label="榜单类型"
        value={leaderboard}
        options={[
          { value: 'rank', label: '综合评分榜' },
          { value: 'settlement', label: '结算榜' },
          { value: 'gmv', label: 'GMV榜' },
          { value: 'sales', label: '销量榜' },
          { value: 'growth', label: '趋势榜' },
        ]}
        onChange={onLeaderboardChange}
        testIdPrefix="leaderboard"
      />
      <FilterChoiceCards
        label="GMV区间"
        value={priceRange}
        options={[
          { value: '全部GMV', label: '全部GMV' },
          { value: '0-50K', label: '0-50K' },
          { value: '50-200K', label: '50-200K' },
          { value: '200-500K', label: '200-500K' },
          { value: '500K以上', label: '500K以上' },
        ]}
        onChange={onPriceRangeChange}
        testIdPrefix="price"
      />
      <label className="search-field">搜索商品<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="输入关键词" data-testid="product.filter.search" /></label>
    </div>
    <div className="selected-path"><span>当前路径：{path}</span><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear.bottom">清除类目</button></div>
  </div></section>;
}




