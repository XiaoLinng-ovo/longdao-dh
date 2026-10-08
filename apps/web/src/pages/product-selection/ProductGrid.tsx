import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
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

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstValue(...values: unknown[]) {
  return values.find((value) => value !== null && value !== undefined && String(value).trim() !== '');
}

function displayRaw(value: unknown): string {
  const selected = firstValue(value);
  if (selected === undefined) return '-';
  if (Array.isArray(selected)) return selected.join(' - ');
  if (isRecord(selected)) {
    if (typeof selected.summary === 'string' && selected.summary.trim()) return selected.summary;
    return Object.entries(selected).map(([key, item]) => `${key}: ${displayRaw(item)}`).join('；');
  }
  return String(selected);
}

function displayMetric(value: number | null | undefined, raw: unknown, suffix = '') {
  if (value !== null && value !== undefined) return `${value}${suffix}`;
  const rawText = displayRaw(raw);
  if (rawText === '-') return '-';
  return suffix && !rawText.endsWith(suffix) ? `${rawText}${suffix}` : rawText;
}

function displayPrice(value: number | null | undefined, raw: unknown) {
  return value === null || value === undefined ? displayRaw(raw) : `¥${value}`;
}

function getCollections(product: Product) {
  const metadata = product.metadata ?? {};
  const rawCollection = isRecord(metadata.rawCollection) ? metadata.rawCollection : {};
  return { metadata, rawCollection };
}

function getProductValue(product: Product, ...keys: string[]) {
  const { metadata, rawCollection } = getCollections(product);
  return firstValue(...keys.flatMap((key) => [metadata[key], rawCollection[key]]));
}

function getCreatorCount(product: Product) {
  const { metadata, rawCollection } = getCollections(product);
  return metadata.creatorCountDerivedFromVideoAppearances === true
    ? firstValue(metadata.collectedCreatorCount, rawCollection.collectedCreatorCount)
    : firstValue(metadata.creatorCountRaw, metadata.creatorCount, rawCollection.creatorCountRaw, rawCollection.creatorCount);
}

function getCollectedPlayText(product: Product) {
  const { metadata } = getCollections(product);
  const observedPlayCountK = typeof metadata.observedPlayCountK === 'number' && Number.isFinite(metadata.observedPlayCountK)
    ? metadata.observedPlayCountK
    : null;
  if (observedPlayCountK === null) return '-';
  const count = observedPlayCountK * 1_000;
  const compact = count >= 100_000_000
    ? `${(count / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`
    : count >= 10_000
      ? `${(count / 10_000).toFixed(1).replace(/\.0$/, '')}万`
      : `${Math.round(count).toLocaleString('zh-CN')}`;
  return `${metadata.playCountIsLowerBound === true ? '≥' : ''}${compact}`;
}

function getScoreTitle(product: Product) {
  const { metadata } = getCollections(product);
  const scoring = isRecord(metadata.scoring) ? metadata.scoring : {};
  const missingScoreFields = Array.isArray(scoring.missingFields) ? scoring.missingFields.map(String) : [];
  const scoreFieldLabels: Record<string, string> = {
    recentMonthSettlementWan: '近一月结算金额',
    recentWeekSettlementWan: '近一周结算金额',
    recentMonthSettlementWanMustBePositive: '近一月结算金额需大于0',
    categorySettlementWan: '类目结算金额',
    totalPlayCountK: metadata.playCountIsLowerBound === true ? '总播放量只有采集下限，不能精确排序' : '总播放量',
    categoryEfficiencyRank: '类目效率排名',
  };
  return [
    '加权综合得分：近一月结算金额×30% + 近一周/近一月结算占比×30% + 类目结算/千次播放效率排名×40%',
    `近一月：${displayRaw(scoring.recentMonthSettlementScore)}分；周/月占比：${typeof scoring.recentWeekShare === 'number' ? `${(scoring.recentWeekShare * 100).toFixed(1)}%` : '-'}，${displayRaw(scoring.recentWeekShareScore)}分；类目效率：¥${displayRaw(scoring.categorySettlementPerThousandPlays)}/千次，第${displayRaw(scoring.categoryEfficiencyRank)}名，${displayRaw(scoring.categoryEfficiencyScore)}分`,
    ...(missingScoreFields.length ? [`缺少输入：${missingScoreFields.map((field) => scoreFieldLabels[field] ?? field).join('、')}`] : []),
  ].join(String.fromCharCode(10));
}

function DetailField({ label, value }: { label: string; value: unknown }) {
  return <div className="product-detail-field"><small>{label}</small><strong>{displayRaw(value)}</strong></div>;
}

function ProductDetailDialog({ product, onClose }: { product: Product; onClose(): void }) {
  const { metadata, rawCollection } = getCollections(product);
  const trend = firstValue(metadata.shortVideoSalesTrend, rawCollection.shortVideoSalesTrend);
  const trendRecord = isRecord(trend) ? trend : null;
  const trendPoints = trendRecord && Array.isArray(trendRecord.points) ? trendRecord.points : [];
  const categoryLabel = [product.category, product.subcategory, product.leafCategory].filter(Boolean).join(' · ');
  const productUrl = displayRaw(getProductValue(product, 'productUrl', 'url', 'link'));
  const brand = getProductValue(product, 'brand', 'brandName');
  const shortVideoSalesAmount = getProductValue(product, 'shortVideoSalesAmountRaw', 'shortVideoSalesAmount');
  const shortVideoAveragePrice = getProductValue(product, 'shortVideoAveragePriceRaw', 'shortVideoAveragePrice');
  const shortVideo30dSalesShare = getProductValue(product, 'shortVideo30dSalesShareRaw', 'shortVideo30dSalesShare');
  const creatorCount = getCreatorCount(product);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return <div className="modal-backdrop product-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal product-detail-modal" role="dialog" aria-modal="true" aria-labelledby={`product-detail-title-${product.id}`} onMouseDown={(event) => event.stopPropagation()}>
      <button type="button" className="modal-close" onClick={onClose} aria-label="关闭商品详情">×</button>
      <div className="product-detail-header">
        <div>
          <span className="eyebrow">商品详情</span>
          <h3 id={`product-detail-title-${product.id}`}>{product.name}</h3>
          <p>{brand ? `${displayRaw(brand)} · ` : ''}{categoryLabel || '暂无类目'} · 商品ID：{product.id}</p>
        </div>
        <div className="product-score-badge" title={getScoreTitle(product)}><small>加权综合得分</small><b>{product.score === null || product.score === undefined ? '待补数据' : product.score}</b></div>
      </div>
      <div className="product-detail-main">
        <div className="product-detail-image-panel">
          {product.imageUrl ? <img className="product-cover-image" src={product.imageUrl} alt={product.name} /> : <span>暂无主图</span>}
        </div>
        <div className="product-detail-sections">
          <section><h4>基础信息</h4><div className="product-detail-fields">
            <DetailField label="品牌" value={brand} />
            <DetailField label="商品标题" value={product.name} />
            <DetailField label="类目" value={categoryLabel} />
            <DetailField label="价格" value={displayPrice(product.price, firstValue(metadata.priceRaw, rawCollection.priceRaw))} />
            <DetailField label="商品ID" value={firstValue(metadata.productId, rawCollection.productId, product.id)} />
            <DetailField label="数据来源" value={product.source ?? metadata.platform ?? rawCollection.platform} />
          </div></section>
          <section><h4>销售与转化</h4><div className="product-detail-fields">
            <DetailField label="总销售额 / GMV" value={product.gmv === null || product.gmv === undefined ? firstValue(metadata.totalSalesAmountRaw, rawCollection.totalSalesAmountRaw) : `¥${(product.gmv / 10000).toFixed(1)}W`} />
            <DetailField label="短视频销售额" value={shortVideoSalesAmount} />
            <DetailField label="销量" value={displayMetric(product.sales, firstValue(metadata.salesCountRaw, rawCollection.salesCountRaw), '件')} />
            <DetailField label="转化率" value={displayMetric(product.conversionRate, firstValue(metadata.conversionRateRaw, rawCollection.conversionRateRaw), '%')} />
            <DetailField label="带货达人数" value={displayMetric(null, creatorCount, '人')} />
            <DetailField label="短视频成交均价" value={shortVideoAveragePrice} />
            <DetailField label="短视频近30天销售占比" value={shortVideo30dSalesShare} />
            <DetailField label="结算金额" value={product.settlement === null || product.settlement === undefined ? null : `¥${product.settlement}`} />
            <DetailField label="佣金率" value={product.commissionRate === null || product.commissionRate === undefined ? null : `${product.commissionRate}%`} />
            <DetailField label="增长率" value={product.growth === null || product.growth === undefined ? null : `${product.growth}%`} />
          </div></section>
          <section><h4>短视频成交趋势</h4><div className="product-detail-trend"><p>{trendRecord ? displayRaw(trendRecord.summary) : displayRaw(trend)}</p>{trendPoints.length > 0 && <ul>{trendPoints.map((point, index) => <li key={`${product.id}-trend-${index}`}>{displayRaw(point)}</li>)}</ul>}</div></section>
          <section><h4>采集信息</h4><div className="product-detail-fields">
            <DetailField label="采集视频播放量" value={getCollectedPlayText(product)} />
            <DetailField label="来源平台" value={metadata.platform ?? rawCollection.platform ?? product.source} />
            <DetailField label="采集时间" value={metadata.collectedAt ?? rawCollection.collectedAt} />
          </div></section>
        </div>
      </div>
      {productUrl !== '-' && <a className="btn outline product-detail-link" href={productUrl} target="_blank" rel="noreferrer">打开商品链接</a>}
    </div>
  </div>;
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
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);

  const openDetail = (product: Product) => setDetailProduct(product);
  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>, product: Product) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openDetail(product);
    }
  };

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
    {!loading && !error && products.length === 0 && <div className="empty" role="status">当前筛选暂无商品，请放宽关键词或清除类目条件。</div>}
    {!loading && !error && products.length > 0 && <div className="product-grid">{products.map((product) => {
      const selected = selectedProductIds.includes(product.id);
      const { metadata, rawCollection } = getCollections(product);
      const creatorCountIsDerived = metadata.creatorCountDerivedFromVideoAppearances === true;
      const creatorCount = getCreatorCount(product);
      const categoryLabel = [product.category, product.subcategory, product.leafCategory].filter(Boolean).join(' · ');
      return <article
        className={`product-card ${selected ? 'checked' : ''}`}
        key={product.id}
        role="button"
        tabIndex={0}
        aria-label={`查看商品详情：${product.name}`}
        onClick={() => openDetail(product)}
        onKeyDown={(event) => handleCardKeyDown(event, product)}
        data-testid={`product.card.${product.id}`}
      >
        <div className="product-cover">{product.imageUrl ? <img className="product-cover-image" src={product.imageUrl} alt={product.name} /> : <span>暂无主图</span>}</div>
        <div className="product-info">
          <div className="product-heading-row">
            <div className="product-heading-copy"><h4>{product.name}</h4>{categoryLabel && <span>{categoryLabel}</span>}</div>
            <div className="product-heading-actions">
              <div className="product-score-badge" title={getScoreTitle(product)} aria-label={getScoreTitle(product)} data-testid={`product.score.${product.id}`}><small>加权综合得分</small><b>{product.score === null || product.score === undefined ? '待补数据' : product.score}</b></div>
              <button type="button" className="product-detail-trigger" onClick={(event) => { event.stopPropagation(); openDetail(product); }}>详情</button>
              <button type="button" className={`check ${selected ? 'on' : ''}`} aria-label={`选择${product.name}`} onClick={(event) => { event.stopPropagation(); onToggleProduct(product.id); }}>{selected ? '✓' : ''}</button>
            </div>
          </div>
          <div className="product-metrics">
            <div><small>主图/价格</small><b>{displayPrice(product.price, firstValue(metadata.priceRaw, rawCollection.priceRaw))}</b></div>
            <div><small>GMV</small><b>{product.gmv === null || product.gmv === undefined ? displayRaw(firstValue(metadata.totalSalesAmountRaw, rawCollection.totalSalesAmountRaw)) : `¥${(product.gmv / 10000).toFixed(1)}W`}</b></div>
            <div><small>销量</small><b>{displayMetric(product.sales, firstValue(metadata.salesCountRaw, rawCollection.salesCountRaw), '件')}</b></div>
            <div><small>结算金额</small><b>{product.settlement === null || product.settlement === undefined ? '-' : `¥${product.settlement}`}</b></div>
            <div><small>佣金率</small><b>{product.commissionRate === null || product.commissionRate === undefined ? '-' : `${product.commissionRate}%`}</b></div>
            <div><small>增长率</small><b className="up">{product.growth === null || product.growth === undefined ? '-' : `${product.growth}%`}</b></div>
            <div><small>转化率</small><b>{displayMetric(product.conversionRate, firstValue(metadata.conversionRateRaw, rawCollection.conversionRateRaw), '%')}</b></div>
            <div><small>{creatorCountIsDerived ? '已采集达人' : '带货达人数'}</small><b>{displayMetric(null, creatorCount, '人')}</b></div>
            <div><small>采集视频播放量</small><b>{getCollectedPlayText(product)}</b></div>
          </div>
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
    {detailProduct && <ProductDetailDialog product={detailProduct} onClose={() => setDetailProduct(null)} />}
  </section>;
}
