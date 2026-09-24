import type { Product } from '../../features/workspace/types';
import { coverColors, leaderboardDescription, leaderboardLabel } from './product-selection-data';

interface ProductGridProps {
  products: Product[];
  selectedProductIds: string[];
  period: string;
  leaderboard: string;
  loading: boolean;
  error: string;
  fallback?: boolean;
  fallbackReason?: string;
  total: number;
  page: number;
  totalPages: number;
  onPageChange(page: number): void;
  onToggleProduct(id: string): void;
}

export function ProductGrid({
  products,
  selectedProductIds,
  period,
  leaderboard,
  loading,
  error,
  fallback = false,
  fallbackReason,
  total,
  page,
  totalPages,
  onPageChange,
  onToggleProduct,
}: ProductGridProps) {
  return <section className="product-selection-results">
    <div className="section-heading">
      <div>
        <h3>商品列表（共 {total} 条）</h3>
        <span>{period} · {leaderboardDescription(leaderboard)} · {leaderboardLabel(leaderboard)}</span>
      </div>
      <span className="status red">已选 {selectedProductIds.length} / {total}</span>
    </div>
    {loading && <div className="empty" role="status">正在加载商品数据...</div>}
    {error && <div className="empty" role="alert">{error}</div>}
    {!loading && !error && fallback && products.length > 0 && (
      <div className="selection-fallback" role="status">
        <strong>已为你展示推荐商品</strong>
        <span>{fallbackReason ?? '当前精确条件暂无数据，已展示同类推荐'}</span>
      </div>
    )}
    {!loading && !error && products.length === 0 && (
      <div className="empty" role="status">当前筛选暂无商品，请放宽关键词或清除类目条件。</div>
    )}
    {!loading && !error && products.length > 0 && <div className="product-grid">{products.map((product) => {
      const selected = selectedProductIds.includes(product.id);
      const weightedScore = product.score ?? Number((product.growth + product.conversionRate * 4).toFixed(1));
      return <article className={`product-card ${selected ? 'checked' : ''}`} key={product.id} onClick={() => onToggleProduct(product.id)} data-testid={`product.card.${product.id}`}>
        <div className="product-cover" style={{ background: coverColors[product.category] ?? '#b7d9ff' }}><span>热销</span><b>{product.name.slice(0, 2)}</b></div>
        <div className="product-info">
          <div className="product-heading-row">
            <div className="product-heading-copy"><h4>{product.name}</h4><span>{product.category} · {product.subcategory}</span></div>
            <div className="product-heading-actions">
              <div className="product-score-badge" title="加权综合得分"><small>加权综合得分</small><b>{weightedScore}</b></div>
              <button className={`check ${selected ? 'on' : ''}`} aria-label={`选择${product.name}`} onClick={(event) => { event.stopPropagation(); onToggleProduct(product.id); }}>{selected ? '✓' : ''}</button>
            </div>
          </div>
          <div className="product-metrics"><div><small>主图/价格</small><b>¥{product.price ?? Math.round(product.gmv / Math.max(product.sales, 1))}</b></div><div><small>GMV</small><b>¥{(product.gmv / 10000).toFixed(1)}W</b></div><div><small>销量</small><b>{product.sales.toLocaleString()}件</b></div><div><small>结算金额</small><b>¥{((product.settlement ?? product.gmv * 0.8) / 10000).toFixed(1)}W</b></div><div><small>佣金率</small><b>{product.commissionRate ?? 5.2}%</b></div><div><small>增长率</small><b className="up">+{product.growth}%</b></div><div><small>转化率</small><b>{product.conversionRate}%</b></div></div>
        </div>
      </article>;
    })}</div>}
    {!loading && !error && totalPages > 0 && <div className="product-pagination" aria-label="商品分页">
      <span>共 {total} 个商品，第 {page} / {totalPages} 页</span>
      <div className="inline-actions">
        <button type="button" className="btn outline" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>上一页</button>
        <button type="button" className="btn outline" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>下一页</button>
      </div>
    </div>}
  </section>;
}


