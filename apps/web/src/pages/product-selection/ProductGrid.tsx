import type { Product } from '../../features/workspace/types';
import { leaderboardDescription, leaderboardLabel } from './product-selection-data';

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
    {!loading && !error && fallback && <div className="selection-fallback" role="status"><strong>已为你展示推荐商品</strong><span>{fallbackReason ?? '当前精确条件暂无数据，已展示同类推荐'}</span></div>}
    {!loading && !error && products.length === 0 && (
      <div className="empty" role="status">当前筛选暂无商品，请放宽关键词或清除类目条件。</div>
    )}
    {!loading && !error && products.length > 0 && <div className="product-grid">{products.map((product) => {
      const selected = selectedProductIds.includes(product.id);
      const displayNumber = (value: number | null | undefined, suffix = '') => value === null || value === undefined ? '-' : `${value}${suffix}`;
      const displayWan = (value: number | null | undefined) => value === null || value === undefined ? '-' : `¥${(value / 10000).toFixed(1)}W`;
      const sourceUrl = typeof product.metadata?.sourceUrl === 'string' ? product.metadata.sourceUrl : undefined;
      return <article className={`product-card ${selected ? 'checked' : ''}`} key={product.id} onClick={() => onToggleProduct(product.id)} data-testid={`product.card.${product.id}`}>
        <div className="product-cover">{product.imageUrl ? <img src={product.imageUrl} alt={product.name} /> : <span>暂无主图</span>}</div>
        <div className="product-info">
          <div className="product-heading-row">
            <div className="product-heading-copy"><h4>{product.name}</h4><span>{product.category} · {product.subcategory}</span></div>
            <div className="product-heading-actions">
              <div className="product-score-badge" title="加权综合得分"><small>加权综合得分</small><b>{displayNumber(product.score)}</b></div>
              <button className={`check ${selected ? 'on' : ''}`} aria-label={`选择${product.name}`} onClick={(event) => { event.stopPropagation(); onToggleProduct(product.id); }}>{selected ? '✓' : ''}</button>
            </div>
          </div>
          <div className="product-metrics"><div><small>主图/价格</small><b>{product.price === null || product.price === undefined ? '-' : `¥${product.price}`}</b></div><div><small>GMV</small><b>{displayWan(product.gmv)}</b></div><div><small>销量</small><b>{product.sales === null || product.sales === undefined ? '-' : `${product.sales.toLocaleString()}件`}</b></div><div><small>结算金额</small><b>{displayWan(product.settlement)}</b></div><div><small>佣金率</small><b>{displayNumber(product.commissionRate, '%')}</b></div><div><small>增长率</small><b className="up">{displayNumber(product.growth, '%')}</b></div><div><small>转化率</small><b>{displayNumber(product.conversionRate, '%')}</b></div></div><div className="product-source">来源：{product.source ?? '-'} · 采集时间：{typeof product.metadata?.collectedAt === 'string' ? product.metadata.collectedAt : '-'} · 数据质量：{typeof product.metadata?.dataQuality === 'string' ? product.metadata.dataQuality : '-'}{sourceUrl ? <> · <a href={sourceUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>查看来源</a></> : ' · 来源 URL：-'}</div>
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


