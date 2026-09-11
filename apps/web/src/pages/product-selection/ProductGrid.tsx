import type { Product } from '../../features/workspace/types';
import { coverColors, leaderboardDescription, leaderboardLabel } from './product-selection-data';

interface ProductGridProps {
  products: Product[];
  selectedProductIds: string[];
  period: string;
  leaderboard: string;
  loading: boolean;
  error: string;
  onToggleProduct(id: string): void;
}

export function ProductGrid({ products, selectedProductIds, period, leaderboard, loading, error, onToggleProduct }: ProductGridProps) {
  return <>
    <div className="section-heading"><div><h3>TOP {products.length} {leaderboardLabel(leaderboard)}</h3><span>{period} · {leaderboardDescription(leaderboard)}</span></div><span className="status red">已选 {selectedProductIds.length} / {products.length}</span></div>
    {loading && <div className="empty" role="status">正在加载商品数据...</div>}
    {error && <div className="empty" role="alert">{error}</div>}
    {!loading && !error && products.length === 0 && <div className="empty">没有符合当前筛选条件的商品。</div>}
    <div className="product-grid">{products.map((product) => {
      const selected = selectedProductIds.includes(product.id);
      return <article className={`product-card ${selected ? 'checked' : ''}`} key={product.id} onClick={() => onToggleProduct(product.id)} data-testid={`product.card.${product.id}`}>
        <div className="product-cover" style={{ background: coverColors[product.category] ?? '#b7d9ff' }}><span>热销</span><b>{product.name.slice(0, 2)}</b></div>
        <div className="product-info"><div><div><h4>{product.name}</h4><span>{product.category} · {product.subcategory}</span></div><button className={`check ${selected ? 'on' : ''}`} aria-label={`选择${product.name}`}>{selected ? '✓' : ''}</button></div>
          <div className="product-metrics"><div><small>主图/价格</small><b>¥{product.price ?? Math.round(product.gmv / Math.max(product.sales, 1))}</b></div><div><small>GMV</small><b>¥{(product.gmv / 10000).toFixed(1)}W</b></div><div><small>销量</small><b>{product.sales.toLocaleString()}件</b></div><div><small>结算金额</small><b>¥{((product.settlement ?? product.gmv * 0.8) / 10000).toFixed(1)}W</b></div><div><small>佣金率</small><b>{product.commissionRate ?? 5.2}%</b></div><div><small>增长率</small><b className="up">+{product.growth}%</b></div><div><small>转化率</small><b>{product.conversionRate}%</b></div><div className="score-metric"><small>加权综合得分</small><b>{product.score ?? (product.growth + product.conversionRate * 4).toFixed(1)}</b></div></div>
        </div>
      </article>;
    })}</div>
  </>;
}
