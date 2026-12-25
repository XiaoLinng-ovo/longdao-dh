import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import type { Product } from '../../features/workspace/types';
import { leaderboardDescription, leaderboardLabel } from './product-selection-data';
import { formatCny } from '../../services/format-cny';

interface ProductGridProps {
  products: Product[];
  selectionMode?: 'creator' | 'merchant';
  selectedProductIds: string[];
  period: string;
  leaderboard: string;
  loading: boolean;
  error: string;
  fallback?: boolean;
  fallbackReason?: string;
  emptyMessage?: string;
  total: number;
  page: number;
  totalPages: number;
  onPageChange(page: number): void;
  onToggleProduct(id: string): void;
}

type UnknownRecord = Record<string, unknown>;

// 暂时隐藏详情中的采集诊断区块，保留数据和实现以便恢复。
const SHOW_COLLECTION_DIAGNOSTICS = false;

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
  return value === null || value === undefined ? displayRaw(raw) : formatCny(value, false);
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

function getDataConfidence(product: Product) {
  const { metadata } = getCollections(product);
  const scoring = isRecord(metadata.scoring) ? metadata.scoring : {};
  const missing = new Set([...(Array.isArray(metadata.missingFields) ? metadata.missingFields : []), ...(Array.isArray(scoring.missingFields) ? scoring.missingFields : [])]);
  const estimated = metadata.gmvCalculationMode === 'settlement_div_commission_estimate'
    || (Array.isArray(scoring.estimatedFields) && scoring.estimatedFields.length > 0);
  const nonExact = Array.isArray(scoring.nonExactFields) && scoring.nonExactFields.length > 0;
  return [estimated ? '含估算指标' : nonExact ? '含区间或下限指标' : '来源数据，未独立核验',
    missing.size ? '已标记缺失/不可用字段 ' + missing.size + ' 项' : metadata.dataQuality === 'complete' ? '评分所需输入完整' : '未提供字段完整性统计',
    '未提供统计置信度'].join('；');
}

function getScoreTitle(product: Product) {
  const { metadata, rawCollection } = getCollections(product);
  const scoring = isRecord(metadata.scoring) ? metadata.scoring : {};
  const missingScoreFields = Array.isArray(scoring.missingFields) ? scoring.missingFields.map(String) : [];
  const estimatedFields = Array.isArray(scoring.estimatedFields) ? scoring.estimatedFields.map(String) : [];
  const estimatedShare = estimatedFields.includes('recentMonthSettlementWan') || estimatedFields.includes('recentWeekSettlementWan');
  const nonExactFields = Array.isArray(scoring.nonExactFields) ? scoring.nonExactFields.map(String) : [];
  const periods = isRecord(rawCollection.periodMetrics) ? rawCollection.periodMetrics : {};
  const month = isRecord(periods['30d']) ? periods['30d'].settlement : undefined;
  const week = isRecord(periods['7d']) ? periods['7d'].settlement : undefined;
  const scoreFieldLabels: Record<string, string> = {
    recentMonthSettlementWan: '近30天结算金额',
    recentWeekSettlementWan: '近7天结算金额',
    recentMonthSettlementWanMustBePositive: '近30天结算金额需大于0',
    categorySettlementWan: '类目结算金额',
    totalPlayCountK: metadata.playCountIsLowerBound === true ? '总播放量只有采集下限，不能精确排序' : '总播放量',
    categoryEfficiencyRank: '行业内效率排名',
  };
  return [
    '加权综合得分：近30天结算金额得分×30% + 近7天/近30天结算占比得分×30% + 行业内效率排名得分×40%',
    ...(metadata.collectionFormat === 'buyin-creator-v1' ? [`采集金额：近30天 ${displayRaw(month)}；近7天 ${displayRaw(week)}`] : []),
    ...(estimatedFields.length ? [`按下限估算：${estimatedFields.map((field) => scoreFieldLabels[field] ?? field).join('、')}。带“+”或区间金额使用下限，原始金额保留；涉及的占比、效率、排名及综合分为估算，不代表真实值或排名下限。`] : []),
    '行业内效率排名按所属行业已采集且具备可用效率数据的全部商品计算；全部行业展示已有行业分数，搜索、筛选和翻页不改变评分，非外部平台全量排名。',
    ...(metadata.collectionFormat === 'buyin-csv-v1' ? ['周/月占比使用CSV已采集占比；未采集周结算原值，无法独立复核占比。'] : []),
    ...(nonExactFields.length ? [`已采集但缺少精确值：${nonExactFields.map((field) => scoreFieldLabels[field] ?? field).join('、')}。下限或区间不能直接当作精确金额计算评分及周/月占比。`] : []),
    `近30天：${displayRaw(scoring.recentMonthSettlementScore)}分；周/月占比${estimatedShare ? '（估算）' : ''}：${typeof scoring.recentWeekShare === 'number' ? `${(scoring.recentWeekShare * 100).toFixed(1)}%` : '-'}，${displayRaw(scoring.recentWeekShareScore)}分；类目效率：¥${displayRaw(scoring.categorySettlementPerThousandPlays)}/千次，第${displayRaw(scoring.categoryEfficiencyRank)}名，${displayRaw(scoring.categoryEfficiencyScore)}分`,
    ...(missingScoreFields.length ? [`未采集/不可用输入：${missingScoreFields.map((field) => scoreFieldLabels[field] ?? field).join('、')}`] : []),
  ].join(String.fromCharCode(10));
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatNumber(value: number, maximumFractionDigits = 1) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits });
}

function beijingTimestamp(value: unknown) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return { iso: value, text: `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}` };
}

function formatMoney(value: number | null | undefined, raw: unknown) {
  if (value === null || value === undefined || !Number.isFinite(value)) return displayRaw(raw);
  return formatCny(value);
}

function getScoringMetrics(product: Product) {
  const { metadata, rawCollection } = getCollections(product);
  const scoring = isRecord(metadata.scoring) ? metadata.scoring : {};
  const periods = isRecord(rawCollection.periodMetrics) ? rawCollection.periodMetrics : {};
  const monthPeriod = isRecord(periods['30d']) ? periods['30d'] : {};
  const weekPeriod = isRecord(periods['7d']) ? periods['7d'] : {};
  const monthWan = finiteNumber(getProductValue(product, 'recentMonthSettlementWan'));
  const estimated = Array.isArray(scoring.estimatedFields) ? scoring.estimatedFields : [];
  const estimatedShare = estimated.includes('recentMonthSettlementWan') || estimated.includes('recentWeekSettlementWan');
  const share = finiteNumber(scoring.recentWeekShare);
  const shareScore = finiteNumber(scoring.recentWeekShareScore);
  const efficiency = finiteNumber(scoring.categorySettlementPerThousandPlays);
  const rank = finiteNumber(scoring.categoryEfficiencyRank);
  const efficiencyScore = finiteNumber(scoring.categoryEfficiencyScore);
  const monthText = displayRaw(firstValue(monthPeriod.settlement, getProductValue(product, 'recentMonthSettlementRaw')));
  return {
    month: monthText !== '-' ? monthText : monthWan === null ? '待补数据' : formatCny(monthWan * 10000),
    share: share === null ? '待补数据' : `${formatNumber(share * 100)}%`,
    shareScore: shareScore === null ? '待补数据' : formatNumber(shareScore),
    efficiency: efficiency === null ? '待补数据' : formatCny(efficiency),
    rank: rank === null ? '待补数据' : `第${rank}名`,
    efficiencyScore: efficiencyScore === null ? '待补数据' : formatNumber(efficiencyScore),
    shareTitle: `近7天结算 ${displayRaw(weekPeriod.settlement)} / 近30天结算 ${monthText}。${estimatedShare ? '按金额下限估算，不代表真实占比或占比下限。' : '周/月占比不是增长率。'}`,
  };
}

function ProductCover({ product, onOpenDetail }: { product: Product; onOpenDetail: () => void }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const hasImage = Boolean(product.imageUrl && product.imageUrl !== failedUrl);
  const rank = finiteNumber(getProductValue(product, 'rank', 'categoryRank'));
  return <button type="button" className="product-cover" aria-label={`查看商品图片与详情：${product.name}`} onClick={(event) => { event.stopPropagation(); onOpenDetail(); }}>
    {hasImage ? <img className="product-cover-image" src={product.imageUrl!} alt={product.name} loading="lazy" onError={() => setFailedUrl(product.imageUrl!)} /> : <span className="product-cover-placeholder">{failedUrl ? '主图加载失败' : '暂无主图'}</span>}
    {rank !== null && rank > 0 && <span className="product-list-rank" aria-label={`当前榜单第${rank}名`}>{rank}</span>}
  </button>;
}

function DetailField({ label, value, title }: { label: string; value: unknown; title?: string }) {
  return <div className="product-detail-field" title={title}><small>{label}</small><strong>{displayRaw(value)}</strong></div>;
}

function ProductDetailDialog({ product, selectionMode, period, onClose }: { product: Product; selectionMode: 'creator' | 'merchant'; period: string; onClose(): void }) {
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
  const isCreatorCollection = metadata.collectionFormat === 'buyin-creator-v1';
  const isCreatorSelection = selectionMode === 'creator';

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
          <p>{!isCreatorSelection && brand ? `${displayRaw(brand)} · ` : ''}{categoryLabel || '暂无类目'} · 商品ID：{product.id}</p>
        </div>
        <div className="product-score-badge" title={getScoreTitle(product)}><small>加权综合得分</small><b>{product.score === null || product.score === undefined ? '待补数据' : product.score}</b></div>
      </div>
      <div className="product-detail-main">
        <div className="product-detail-image-panel">
          {product.imageUrl ? <img className="product-cover-image" src={product.imageUrl} alt={product.name} /> : <span>{isCreatorCollection ? '本次文件未提供主图' : '暂无主图'}</span>}
        </div>
        <div className="product-detail-sections">
          <section><h4>基础信息</h4><div className="product-detail-fields">
            {!isCreatorSelection && <DetailField label="品牌" value={brand} />}
            <DetailField label="商品标题" value={product.name} />
            <DetailField label="类目" value={categoryLabel} />
            <DetailField label="价格" value={displayPrice(product.price, firstValue(metadata.priceRaw, rawCollection.priceRaw))} />
            <DetailField label="商品ID" value={firstValue(metadata.productId, rawCollection.productId, product.id)} />
            <DetailField label="数据范围" value={metadata.sharedCatalogueWorkspaceId ? '平台共享商品库' : '当前工作空间数据'} />
            <DetailField label="数据来源" value={product.source ?? metadata.platform ?? rawCollection.platform} />
            <DetailField label="采集批次时间（北京时间）" value={beijingTimestamp(metadata.collectionBatchAt ?? metadata.collectedAt)?.text} />
            {typeof metadata.collectionRunId === 'string' && <DetailField label="采集批次 ID" value={metadata.collectionRunId} />}
            <DetailField label="统计窗口" value={period} />
            <DetailField label="可信状态" title={getScoreTitle(product)} value={getDataConfidence(product)} />
            <DetailField label="GMV口径" value={metadata.gmvCalculationMode === 'settlement_div_commission_estimate' ? '按结算金额与佣金率估算，非平台成交GMV' : '来源统计口径'} />
          </div></section>
          <section><h4>销售与转化</h4><div className="product-detail-fields">
            <DetailField label={metadata.gmvCalculationMode === 'settlement_div_commission_estimate' ? 'GMV（估算）' : '总销售额 / GMV'} title={formatCny(product.gmv, false)} value={formatMoney(product.gmv, firstValue(metadata.totalSalesAmountRaw, rawCollection.totalSalesAmountRaw))} />
            {!isCreatorSelection && <DetailField label="短视频销售额" value={shortVideoSalesAmount} />}
            <DetailField label="销量" value={displayMetric(product.sales, firstValue(metadata.salesCountRaw, rawCollection.salesCountRaw), '件')} />
            <DetailField label="转化率" value={displayMetric(product.conversionRate, firstValue(metadata.conversionRateRaw, rawCollection.conversionRateRaw), '%')} />
            <DetailField label={metadata.creatorCountDerivedFromVideoAppearances === true ? '已采集达人' : '带货达人数'} value={displayMetric(null, creatorCount, '人')} />
            {!isCreatorSelection && <DetailField label="短视频成交均价" value={shortVideoAveragePrice} />}
            {!isCreatorSelection && <DetailField label="短视频近30天销售占比" value={shortVideo30dSalesShare} />}
            <DetailField label="结算金额" title={formatCny(product.settlement, false)} value={formatMoney(product.settlement, firstValue(metadata.settlementAmountRaw, rawCollection.settlementAmountRaw))} />
            <DetailField label="佣金率" value={displayMetric(product.commissionRate, firstValue(metadata.commissionRateRaw, rawCollection.commissionRateRaw), '%')} />
            <DetailField label="行业内效率排名" value={getScoringMetrics(product).rank} />
            <DetailField label="评分更新时间（北京时间）" value={beijingTimestamp(product.metadata?.scoringUpdatedAt)?.text ?? '暂无'} />
          </div></section>
          {SHOW_COLLECTION_DIAGNOSTICS && isCreatorCollection && <section><h4>本次达人采集</h4><div className="product-detail-fields">
            <DetailField label="统计周期" value={metadata.dataPeriod} />
            <DetailField label="店铺" value={rawCollection.shopName} />
            <DetailField label="店铺评分" value={rawCollection.shopScore} />
            <DetailField label="好评率" value={rawCollection.goodRate} />
            <DetailField label="累计已售" value={rawCollection.sold} />
            <DetailField label="累计带货达人数" value={rawCollection.promoterCount} />
            <DetailField label="采集备注" value={rawCollection.note} />
            <DetailField label="视频明细状态" value={rawCollection.videoDetailStatus === 'pending' ? '待继续采集' : rawCollection.videoDetailStatus} />
            <DetailField label="视频采集说明" value={rawCollection.videoDetailNote} />
            <DetailField label="带货内容数" value={metadata.contentCountRaw} />
            <DetailField label="视频列表总数" value={metadata.declaredVideoCount} />
            <DetailField label="商品曝光数（非视频播放量）" value={metadata.productExposureRaw} />
            {(['7d', '30d'] as const).map((key) => {
              const metrics = isRecord(rawCollection.periodMetrics) && isRecord(rawCollection.periodMetrics[key]) ? rawCollection.periodMetrics[key] : {};
              return <DetailField key={key} label={key === '7d' ? '近7天原始数据' : '近30天原始数据'} value={`结算 ${displayRaw(metrics.settlement)}；销量 ${displayRaw(metrics.salesVolume)}；达人 ${displayRaw(metrics.promoters)}；转化 ${displayRaw(metrics.conversion)}；带货内容 ${displayRaw(metrics.contents)}；商品曝光 ${displayRaw(metrics.views)}`} />;
            })}
          </div>
          {Array.isArray(rawCollection.videos7d) && <div className="product-collected-videos"><h4>已采集视频明细（{rawCollection.videos7d.filter(isRecord).length} 条）</h4>{rawCollection.videos7d.filter(isRecord).map((video, index) =>
            <div key={index} className="product-collected-video"><strong>{displayRaw(video.title)}</strong><div className="product-detail-fields">
              <DetailField label="达人" value={video.creator} />
              <DetailField label="发布时间" value={firstValue(video.publishTime, video.date)} />
              <DetailField label="视频商品销量" value={video.productSales} />
              <DetailField label="视频商品结算金额" value={video.productSettlement} />
              <DetailField label="视频转化率" value={video.conversion} />
              <DetailField label="达人粉丝数" value={video.creatorFollowers} />
              <DetailField label="点赞数" value={video.likes} />
              <DetailField label="评论数" value={video.comments} />
              <DetailField label="收藏数" value={video.favorites} />
              <DetailField label="分享数" value={video.shares} />
              <DetailField label="视频时长（秒）" value={video.durationSec} />
              <DetailField label="视频ID" value={video.videoId} />
            </div>{typeof video.videoUrl === 'string' && /^https:\/\/(?:www\.)?douyin\.com\/video\/\d+(?:[?#].*)?$/.test(video.videoUrl)
              ? <a className="btn outline" href={video.videoUrl} target="_blank" rel="noreferrer">查看原视频：{displayRaw(video.title)}</a> : <p>此条视频尚未采集原视频链接</p>}</div>)}
          </div>}
          <details className="product-collection-original"><summary>查看完整原始采集数据</summary><pre>{JSON.stringify(isRecord(rawCollection.originalCollection) ? rawCollection.originalCollection : rawCollection, null, 2)}</pre></details>
          </section>}
          {SHOW_COLLECTION_DIAGNOSTICS && isCreatorCollection && <section><h4>评分依据与数据状态</h4><p className="product-collection-notice" style={{ whiteSpace: 'pre-line' }}>{getScoreTitle(product)}</p></section>}
          {!isCreatorSelection && <section><h4>短视频成交趋势</h4><div className="product-detail-trend"><p>{trendRecord ? displayRaw(trendRecord.summary) : displayRaw(trend)}</p>{trendPoints.length > 0 && <ul>{trendPoints.map((point, index) => <li key={`${product.id}-trend-${index}`}>{displayRaw(point)}</li>)}</ul>}</div></section>}
          {!isCreatorSelection && <section><h4>采集信息</h4><div className="product-detail-fields">
            <DetailField label="采集视频播放量" value={getCollectedPlayText(product)} />
            <DetailField label="来源平台" value={metadata.platform ?? rawCollection.platform ?? product.source} />
          </div></section>}
        </div>
      </div>
      {productUrl !== '-' && <a className="btn outline product-detail-link" href={productUrl} target="_blank" rel="noreferrer">打开商品链接</a>}
    </div>
  </div>;
}

export function ProductGrid({
  products,
  selectionMode = 'merchant',
  selectedProductIds,
  period,
  leaderboard,
  loading,
  error,
  fallback = false,
  fallbackReason,
  emptyMessage = '当前筛选暂无商品，请放宽关键词或清除类目条件。',
  total,
  page,
  totalPages,
  onPageChange,
  onToggleProduct,
}: ProductGridProps) {
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);

  const openDetail = (product: Product) => setDetailProduct(product);
  const selectedIds = new Set(selectedProductIds);
  const selectedOnPage = new Set(products.filter((product) => selectedIds.has(product.id)).map((product) => product.id)).size;

  return <section className="product-selection-results">
    <div className="section-heading">
      <div>
        <h3>商品列表（共 {total} 条）</h3>
        <span>{period} · {leaderboardDescription(leaderboard)} · {leaderboardLabel(leaderboard)}</span>
      </div>
      <div className="section-heading__actions" aria-label="商品选择统计">
        {!loading && !error && <span className="status green" data-testid="product.selection.page-count">本页已选 {selectedOnPage} / {products.length}</span>}
      </div>
    </div>
    {loading && <OperationProgress title="正在加载商品数据..." />}
    {error && <div className="empty" role="alert">{error}</div>}
    {!loading && !error && fallback && <div className="selection-fallback" role="status"><strong>已为你展示推荐商品</strong><span>{fallbackReason ?? '当前精确条件暂无数据，已展示同类推荐'}</span></div>}
    {!loading && !error && products.length === 0 && <div className="empty" role="status">{emptyMessage}</div>}
    {!loading && !error && products.length > 0 && <div className="product-grid">{products.map((product) => {
      const selected = selectedProductIds.includes(product.id);
      const { metadata, rawCollection } = getCollections(product);
      const collectedText = (value: string) => value === '-' ? '待补数据' : value;
      const scoringMetrics = getScoringMetrics(product);
      const batchTime = beijingTimestamp(product.metadata?.collectionBatchAt ?? product.metadata?.collectedAt);
      const scoreTime = beijingTimestamp(product.metadata?.scoringUpdatedAt);
      const brand = getProductValue(product, 'brand', 'brandName');
      const categoryLabel = [product.category, product.subcategory, product.leafCategory].filter(Boolean).join(' · ');
      return <article
        className={`product-card product-list-card ${selected ? 'checked' : ''}`}
        key={product.id}
        role="group"
        aria-label={`商品：${product.name}`}
        onClick={() => onToggleProduct(product.id)}
        data-testid={`product.card.${product.id}`}
      >
        <ProductCover product={product} onOpenDetail={() => openDetail(product)} />
        <div className="product-info">
          <div className="product-heading-row">
            <div className="product-heading-copy"><h4><button type="button" className="product-title-trigger" title={product.name} aria-haspopup="dialog" onClick={(event) => { event.stopPropagation(); openDetail(product); }}>{product.name}</button></h4><div className="product-list-tags">{Boolean(brand) && <span>{displayRaw(brand)}</span>}{categoryLabel && <span>{categoryLabel}</span>}</div></div>
            <div className="product-heading-actions">
              <button type="button" className="product-detail-trigger" onClick={(event) => { event.stopPropagation(); openDetail(product); }}>详情</button>
              <div className={`product-score-badge ${product.score === null || product.score === undefined ? 'is-missing' : ''}`} title={getScoreTitle(product)} aria-label={getScoreTitle(product)} data-testid={`product.score.${product.id}`}><small>加权综合得分</small><b>{product.score === null || product.score === undefined ? '待补数据' : product.score}</b></div>
              <button type="button" className={`check ${selected ? 'on' : ''}`} aria-label={`选择${product.name}`} aria-pressed={selected} data-testid={`product.select.${product.id}`} onClick={(event) => { event.stopPropagation(); onToggleProduct(product.id); }}>{selected ? '✓' : ''}</button>
            </div>
          </div>
          <div className="product-metrics product-primary-metrics" aria-label={`${period}商品指标`}>
            <div><small>主图/价格</small><b>{collectedText(displayPrice(product.price, firstValue(metadata.priceRaw, rawCollection.priceRaw)))}</b></div>
            <div title={formatCny(product.gmv, false) + '；' + (metadata.gmvCalculationMode === 'settlement_div_commission_estimate' ? '按CSV口径：总结算金额 ÷ 佣金率；仅为估算GMV，不是平台成交GMV' : `${period}销售额；以来源统计口径为准`)}><small>{metadata.gmvCalculationMode === 'settlement_div_commission_estimate' ? 'GMV（估算）' : 'GMV'}</small><b className="product-metric-highlight product-metric-financial">{collectedText(formatMoney(product.gmv, firstValue(metadata.totalSalesAmountRaw, rawCollection.totalSalesAmountRaw)))}</b></div>
            <div><small>销量</small><b>{collectedText(product.sales === null || product.sales === undefined ? displayMetric(null, firstValue(metadata.salesCountRaw, rawCollection.salesCountRaw), '件') : `${formatNumber(product.sales, 0)}件`)}</b></div>
            <div title={formatCny(product.settlement, false)}><small>结算金额</small><b className="product-metric-highlight product-metric-financial">{collectedText(formatMoney(product.settlement, firstValue(metadata.settlementAmountRaw, rawCollection.settlementAmountRaw)))}</b></div>
            <div><small>佣金率</small><b>{collectedText(displayMetric(product.commissionRate, firstValue(metadata.commissionRateRaw, rawCollection.commissionRateRaw), '%'))}</b></div>
            <div><small>转化率</small><b>{collectedText(displayMetric(product.conversionRate, firstValue(metadata.conversionRateRaw, rawCollection.conversionRateRaw), '%'))}</b></div>
          </div>
          <div className="product-metrics product-scoring-metrics" aria-label="商品评分依据" data-testid={`product.scoring-metrics.${product.id}`}>
            <div title="固定展示近30天结算金额，保留采集原值和下限标记"><small>近月结算金额</small><b className="product-metric-highlight product-metric-financial">{scoringMetrics.month}</b></div>
            <div title={scoringMetrics.shareTitle}><small>近周占比</small><b>{scoringMetrics.share}</b></div>
            <div title="近7天/近30天结算占比的评分，综合分权重30%"><small>近周占比得分</small><b>{scoringMetrics.shareScore}</b></div>
            <div title="同口径类目结算金额 ÷ 视频播放量（千次）；不使用商品曝光量替代"><small>千次播放结算金额</small><b className="product-metric-highlight product-metric-financial">{scoringMetrics.efficiency}</b></div>
            <div title={`所属行业：${displayRaw(metadata.scoringIndustry ?? product.category)}；按行业完整商品库的千次播放结算效率排名，搜索、筛选和翻页不改变名次；缺少效率数据不参与排名`}><small>行业内效率排名</small><b>{scoringMetrics.rank}</b></div>
            <div title="行业内效率排名的评分，综合分权重40%"><small>千次播放结算得分</small><b>{scoringMetrics.efficiencyScore}</b></div>
          </div>
          {batchTime && <p className="product-scoring-updated" title="最近一次实际采到此商品的批次；北京时间">采集批次时间：<time dateTime={batchTime.iso}>{batchTime.text}</time></p>}
          <p className="product-scoring-updated" title="未过期商品的行业评分重算时间，不代表此商品被重新采集或延长保留期；北京时间">评分更新时间：{scoreTime ? <time dateTime={scoreTime.iso}>{scoreTime.text}</time> : '暂无'}</p>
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
      {detailProduct && <ProductDetailDialog product={detailProduct} selectionMode={selectionMode} period={period} onClose={() => setDetailProduct(null)} />}
  </section>;
}
