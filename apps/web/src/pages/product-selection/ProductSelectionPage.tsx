import { useEffect, useMemo, useState } from 'react';
import type { Product, ProductFilters } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { ProductConfirmBar } from './ProductConfirmBar';
import { ProductFilters as ProductFiltersPanel } from './ProductFilters';
import { ProductGrid } from './ProductGrid';
import { ProductStartCard } from './ProductStartCard';
import { toFilters } from './product-selection-data';
import { logOperation } from '../../services/operation-log';

type ProductList = (filters: ProductFilters) => Promise<Product[]>;

export interface ProductSelectionPageProps {
  selectedProductIds: string[];
  listProducts?: ProductList;
  onSelectedProductIdsChange(ids: string[]): void;
  onConfirm(): void;
}

export function ProductSelectionPage({ selectedProductIds, listProducts = apiClient.products.list, onSelectedProductIdsChange, onConfirm }: ProductSelectionPageProps) {
  const [started, setStarted] = useState(true);
  const [category, setCategory] = useState('全部类目');
  const [subcategory, setSubcategory] = useState('全部子类目');
  const [leafCategory, setLeafCategory] = useState('全部三级类目');
  const [keyword, setKeyword] = useState('');
  const [period, setPeriod] = useState('近7天');
  const [leaderboard, setLeaderboard] = useState('rank');
  const [priceRange, setPriceRange] = useState('全部GMV');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const filters = useMemo(() => toFilters(category, keyword, period, subcategory, leafCategory, leaderboard, priceRange), [category, keyword, period, subcategory, leafCategory, leaderboard, priceRange]);

  useEffect(() => {
    if (!started) return;
    let active = true;
    setLoading(true);
    setError('');
    listProducts(filters)
      .then((nextProducts) => { if (active) setProducts(nextProducts); })
      .catch(() => { if (active) setError('商品数据暂时无法加载，请稍后重试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [filters, listProducts, started]);

  const toggleProduct = (id: string) => {
    onSelectedProductIdsChange(selectedProductIds.includes(id)
      ? selectedProductIds.filter((selectedId) => selectedId !== id)
      : [...selectedProductIds, id]);
  };
  const clearSelection = () => { onSelectedProductIdsChange([]); logOperation('product.clear'); };
  const resetCategory = () => {
    setCategory('全部类目');
    setSubcategory('全部子类目');
    setLeafCategory('全部三级类目');
  };

  return <>
    <div className="page-header">
      <div>
        <span className="eyebrow">01 · 数据选品</span>
        <h2>从高潜商品开始</h2>
        <p>多级类目、统计周期和榜单类型组合筛选，快速锁定值得投入的商品</p>
      </div>
      <div className="inline-actions">
        <span className="status green">数据已更新</span>
        <button className="btn outline" onClick={clearSelection}>清空选择</button>
      </div>
    </div>
    <>
      <ProductStartCard category={category} onCategoryChange={(value) => { setCategory(value); setSubcategory('全部子类目'); setLeafCategory('全部三级类目'); logOperation('product.category.select', value); }} onStart={() => { setStarted(true); logOperation('product.start'); }} />
      {started && <>
      <ProductFiltersPanel
        category={category} subcategory={subcategory} leafCategory={leafCategory}
        period={period} leaderboard={leaderboard} priceRange={priceRange} keyword={keyword}
        onCategoryChange={(value) => { setCategory(value); setSubcategory('全部子类目'); setLeafCategory('全部三级类目'); logOperation('product.filter.category', value); }}
        onSubcategoryChange={(value) => { setSubcategory(value); setLeafCategory('全部三级类目'); logOperation('product.filter.subcategory', value); }}
        onLeafCategoryChange={(value) => { setLeafCategory(value); logOperation('product.filter.leaf', value); }} onPeriodChange={(value) => { setPeriod(value); logOperation('product.filter.period', value); }}
        onLeaderboardChange={(value) => { setLeaderboard(value); logOperation('product.filter.leaderboard', value); }} onPriceRangeChange={(value) => { setPriceRange(value); logOperation('product.filter.gmv', value); }}
        onKeywordChange={setKeyword} onClearCategory={() => { resetCategory(); logOperation('product.filter.category.clear'); }}
      />
      <ProductGrid products={products} selectedProductIds={selectedProductIds} period={period} leaderboard={leaderboard} loading={loading} error={error} onToggleProduct={toggleProduct} />
      <ProductConfirmBar selectedCount={selectedProductIds.length} onSelectAll={() => onSelectedProductIdsChange(products.map((product) => product.id))} onConfirm={onConfirm} />
      </>}
    </>
  </>;
}
