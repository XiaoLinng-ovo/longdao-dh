import { categoryOptions, getLeafOptions, getSubcategoryOptions } from '../../features/products/catalog';

interface ProductFiltersProps {
  category: string;
  subcategory: string;
  leafCategory: string;
  period: string;
  leaderboard: string;
  priceRange: string;
  keyword: string;
  onCategoryChange(category: string): void;
  onSubcategoryChange(subcategory: string): void;
  onLeafCategoryChange(leafCategory: string): void;
  onPeriodChange(period: string): void;
  onLeaderboardChange(leaderboard: string): void;
  onPriceRangeChange(priceRange: string): void;
  onKeywordChange(keyword: string): void;
  onClearCategory(): void;
}

export function ProductFilters({
  category, subcategory, leafCategory, period, leaderboard, priceRange, keyword,
  onCategoryChange, onSubcategoryChange, onLeafCategoryChange, onPeriodChange,
  onLeaderboardChange, onPriceRangeChange, onKeywordChange, onClearCategory,
}: ProductFiltersProps) {
  const path = [category, subcategory, leafCategory].filter((value) => !value.startsWith('全部')).join(' / ') || '全部类目';
  return <section className="card filter-card"><div className="card-body">
    <div className="filter-row">
      <label>行业类目<select value={category} onChange={(event) => onCategoryChange(event.target.value)} data-testid="product.category.select">{categoryOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>二级类目<select value={subcategory} onChange={(event) => onSubcategoryChange(event.target.value)} disabled={category === '全部类目'}>{getSubcategoryOptions(category).map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>三级类目<select value={leafCategory} onChange={(event) => onLeafCategoryChange(event.target.value)} disabled={subcategory === '全部子类目'}>{getLeafOptions(subcategory).map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>统计周期<select value={period} onChange={(event) => onPeriodChange(event.target.value)}><option>近7天</option><option>近30天</option></select></label>
      <label>榜单类型<select value={leaderboard} onChange={(event) => onLeaderboardChange(event.target.value)} data-testid="product.filter.leaderboard"><option value="rank">综合评分榜</option><option value="settlement">结算榜</option><option value="gmv">GMV榜</option><option value="sales">销量榜</option><option value="growth">趋势榜</option></select></label>
      <label>GMV区间<select value={priceRange} onChange={(event) => onPriceRangeChange(event.target.value)} data-testid="product.filter.price"><option>全部GMV</option><option>0-50K</option><option>50-200K</option><option>200-500K</option><option>500K以上</option></select></label>
      <label className="search-field">搜索商品<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="输入关键词" data-testid="product.filter.search" /></label>
    </div>
    <div className="selected-path"><span>当前路径：{path}</span><button className="link-button" onClick={onClearCategory} data-testid="product.category.clear">清除类目</button></div>
  </div></section>;
}
