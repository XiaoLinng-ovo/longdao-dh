import { useEffect, useMemo, useState } from 'react';
import type { Product, ProductFilters } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';

type ProductList = (filters: ProductFilters) => Promise<Product[]>;

export interface ProductSelectionPageProps {
  selectedProductIds: string[];
  listProducts?: ProductList;
  onSelectedProductIdsChange(ids: string[]): void;
  onConfirm(): void;
}

const categories = ['全部类目', '美妆', '服饰', '食品', '家居'];
const coverColors: Record<string, string> = {
  美妆: '#ffb3c1',
  服饰: '#c6b4ff',
  食品: '#d7b58c',
  家居: '#b7e2d2',
};

function toFilters(category: string, keyword: string, period: string): ProductFilters {
  return {
    categoryPath: category === '全部类目' ? [] : [category],
    leaderboard: 'rank',
    period: period === '近30天' ? '30d' : '7d',
    keyword,
  };
}

export function ProductSelectionPage({
  selectedProductIds,
  listProducts = apiClient.products.list,
  onSelectedProductIdsChange,
  onConfirm,
}: ProductSelectionPageProps) {
  const [started, setStarted] = useState(selectedProductIds.length > 0);
  const [category, setCategory] = useState('全部类目');
  const [keyword, setKeyword] = useState('');
  const [period, setPeriod] = useState('近7天');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const filters = useMemo(() => toFilters(category, keyword, period), [category, keyword, period]);

  useEffect(() => {
    if (!started) return;
    let active = true;
    setLoading(true);
    setError('');
    listProducts(filters)
      .then((nextProducts) => {
        if (active) setProducts(nextProducts);
      })
      .catch(() => {
        if (active) setError('商品数据暂时无法加载，请稍后重试。');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [filters, listProducts, started]);

  const toggleProduct = (id: string) => {
    onSelectedProductIdsChange(selectedProductIds.includes(id)
      ? selectedProductIds.filter((selectedId) => selectedId !== id)
      : [...selectedProductIds, id]);
  };

  const clearSelection = () => {
    setStarted(false);
    onSelectedProductIdsChange([]);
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

    {!started ? <section className="card start-card">
      <div className="start-icon">◈</div>
      <h3>选择你的增长赛道</h3>
      <p>从实时榜单中发现高潜商品，确认后自动匹配全网爆款短视频素材。</p>
      <div className="category-pills">
        {categories.map((item) => <button key={item} className={category === item ? 'selected' : ''} onClick={() => setCategory(item)}>{item}</button>)}
      </div>
      <button className="btn primary large" onClick={() => setStarted(true)} data-testid="product.start">开始智能选品 ↗</button>
    </section> : <>
      <section className="card filter-card"><div className="card-body">
        <div className="filter-row">
          <label>行业类目<select value={category} onChange={(event) => setCategory(event.target.value)} data-testid="product.category.select">{categories.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>统计周期<select value={period} onChange={(event) => setPeriod(event.target.value)}><option>近7天</option><option>近30天</option></select></label>
          <label>榜单类型<select><option>综合评分榜</option><option>GMV榜</option><option>销量榜</option><option>趋势榜</option></select></label>
          <label className="search-field">搜索商品<input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="输入关键词" data-testid="product.filter.search" /></label>
        </div>
        <div className="selected-path"><span>当前路径：{category}</span><button className="link-button" onClick={() => setCategory('全部类目')} data-testid="product.category.clear">清除类目</button></div>
      </div></section>
      <div className="section-heading"><div><h3>TOP {products.length} 综合评分榜</h3><span>{period} · 按加权综合得分排序</span></div><span className="status red">已选 {selectedProductIds.length} / {products.length}</span></div>
      {loading && <div className="empty" role="status">正在加载商品数据...</div>}
      {error && <div className="empty" role="alert">{error}</div>}
      {!loading && !error && products.length === 0 && <div className="empty">没有符合当前筛选条件的商品。</div>}
      <div className="product-grid">{products.map((product) => <article className={`product-card ${selectedProductIds.includes(product.id) ? 'checked' : ''}`} key={product.id} onClick={() => toggleProduct(product.id)} data-testid={`product.card.${product.id}`}>
        <div className="product-cover" style={{ background: coverColors[product.category] ?? '#b7d9ff' }}><span>热销</span><b>{product.name.slice(0, 2)}</b></div>
        <div className="product-info"><div><div><h4>{product.name}</h4><span>{product.category} · {product.subcategory}</span></div><button className={`check ${selectedProductIds.includes(product.id) ? 'on' : ''}`} aria-label={`选择${product.name}`}>{selectedProductIds.includes(product.id) ? '✓' : ''}</button></div>
          <div className="product-metrics"><div><small>GMV</small><b>¥{(product.gmv / 10000).toFixed(1)}W</b></div><div><small>增长</small><b className="up">+{product.growth}%</b></div><div><small>转化率</small><b>{product.conversionRate}%</b></div></div>
        </div>
      </article>)}</div>
      <div className="sticky-confirm"><span>已勾选 <b>{selectedProductIds.length}</b> 个商品，确认后进入 <strong>短视频素材筛选</strong></span><div><button className="btn outline" onClick={() => onSelectedProductIdsChange(products.map((product) => product.id))} data-testid="product.select.all">全选当前榜单</button><button className="btn primary" disabled={!selectedProductIds.length} onClick={onConfirm} data-testid="product.confirm">确认商品，筛选素材 ↗</button></div></div>
    </>}
  </>;
}
