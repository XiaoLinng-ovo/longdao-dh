import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProductGrid } from './ProductGrid';
import type { Product } from '../../features/workspace/types';

describe('ProductGrid', () => {

  it.each(['creator', 'merchant'] as const)('按选品模式展示商品详情字段（%s）', (selectionMode) => {
    const product: Product = {
      id: 'hidden-diagnostics', name: '详情展示商品', category: '家居日用', subcategory: '', leafCategory: '',
      price: 99, gmv: 120000, sales: 300, growth: null, conversionRate: 8.5, score: 86.5,
      metadata: {
        collectionFormat: 'doubao_search', brand: '保留品牌', productUrl: 'https://example.com/product',
        shortVideoSalesTrend: { summary: '成交趋势上升', points: [] },
        scoring: { recentWeekShare: 0.5, recentWeekShareScore: 100 },
        rawCollection: { shopName: '不展示的采集店铺', videoDetailNote: '不展示的诊断说明', videoDetailStatus: 'pending',
          periodMetrics: { '7d': { settlement: '¥60万+' }, '30d': { settlement: '¥120万+' } } },
      },
    };
    render(<ProductGrid products={[product]} selectionMode={selectionMode} selectedProductIds={[]} period="近7天" leaderboard="rank"
      loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
    expect(screen.getByTestId('product.score.hidden-diagnostics')).toHaveTextContent('86.5');
    expect(screen.getByText('近周占比').parentElement).toHaveTextContent('50%');
    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('统计窗口').parentElement).toHaveTextContent('近7天');
    for (const heading of ['基础信息', '销售与转化']) {
      expect(dialog.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    for (const text of ['本次达人采集', '评分依据与数据状态', '查看完整原始采集数据', '不展示的采集店铺', '不展示的诊断说明']) {
      expect(dialog.queryByText(text)).not.toBeInTheDocument();
    }
    if (selectionMode === 'creator') {
      for (const label of ['品牌', '短视频销售额', '短视频成交均价', '短视频近30天销售占比']) {
        expect(dialog.queryByText(label, { exact: true })).not.toBeInTheDocument();
      }
      for (const heading of ['短视频成交趋势', '采集信息']) {
        expect(dialog.queryByRole('heading', { name: heading })).not.toBeInTheDocument();
      }
      expect(dialog.queryByText('保留品牌')).not.toBeInTheDocument();
      expect(dialog.queryByText('成交趋势上升')).not.toBeInTheDocument();
    } else {
      for (const label of ['品牌', '短视频销售额', '短视频成交均价', '短视频近30天销售占比']) {
        expect(dialog.getByText(label, { exact: true })).toBeInTheDocument();
      }
      for (const heading of ['短视频成交趋势', '采集信息']) {
        expect(dialog.getByRole('heading', { name: heading })).toBeInTheDocument();
      }
      expect(dialog.getByText('保留品牌')).toBeInTheDocument();
      expect(dialog.getByText('成交趋势上升')).toBeInTheDocument();
    }
    expect(dialog.getByText('86.5')).toBeInTheDocument();
    expect(dialog.getByText('可信状态').parentElement).toHaveTextContent('来源数据，未独立核验');
    expect(dialog.getByText('可信状态').parentElement).toHaveTextContent('未提供统计置信度');
    expect(dialog.getByRole('link', { name: '打开商品链接' })).toHaveAttribute('href', 'https://example.com/product');
    expect(product.metadata?.rawCollection).toHaveProperty('shopName', '不展示的采集店铺');
  });

  it('分别统计本页和累计选择，不将历史选择与当前榜单总数拼成比例', () => {
    const products: Product[] = [
      { id: 'current-1', name: '当前商品1', category: '家居日用', subcategory: '', leafCategory: '', gmv: null, growth: null, conversionRate: null, sales: null },
      { id: 'current-2', name: '当前商品2', category: '家居日用', subcategory: '', leafCategory: '', gmv: null, growth: null, conversionRate: null, sales: null },
    ];
    const historicalIds = Array.from({ length: 355 }, (_, index) => `historical-${index}`);
    const props = { products, selectedProductIds: [...historicalIds, 'current-1', 'current-1'],
      period: '近7天', leaderboard: 'rank', loading: false, error: '', total: 107,
      page: 1, totalPages: 6, onPageChange: vi.fn(), onToggleProduct: vi.fn() };
    const { rerender } = render(<ProductGrid {...props} />);
    expect(screen.getByTestId('product.selection.page-count')).toHaveTextContent('本页已选 1 / 2');
    expect(screen.queryByText('已选 356 / 107')).not.toBeInTheDocument();
    expect(screen.queryByText(/累计已选/)).not.toBeInTheDocument();
    expect(screen.getByTestId('product.select.current-1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('product.select.current-2')).toHaveAttribute('aria-pressed', 'false');

    rerender(<ProductGrid {...props} products={[]} page={2} />);
    expect(screen.getByTestId('product.selection.page-count')).toHaveTextContent('本页已选 0 / 0');
    rerender(<ProductGrid {...props} loading />);
    expect(screen.queryByTestId('product.selection.page-count')).not.toBeInTheDocument();
    rerender(<ProductGrid {...props} error="加载失败" />);
    expect(screen.queryByTestId('product.selection.page-count')).not.toBeInTheDocument();
    rerender(<ProductGrid {...props} selectedProductIds={[]} />);
    expect(screen.getByTestId('product.selection.page-count')).toHaveTextContent('本页已选 0 / 2');
  });

  it('优先展示采集文件中的原始指标，并移除卡片底部辅助小字', () => {
    render(
      <ProductGrid
        products={[{
          id: 'p1',
          name: '真实采集商品',
          category: '家居日用',
          subcategory: '',
          leafCategory: '',
          price: null,
          gmv: null,
          sales: null,
          growth: null,
          conversionRate: null,
          metadata: {
            collectedCreatorCount: 2,
            creatorCountDerivedFromVideoAppearances: true,
            observedPlayCountK: 18_000,
            playCountIsLowerBound: true,
            rawCollection: {
              priceRaw: '¥199',
              totalSalesAmountRaw: '50万-100万',
              salesCountRaw: '2.5万件',
              conversionRateRaw: '12.6%',
            },
          },
        }]}
        selectedProductIds={[]}
        period="近30天"
        leaderboard="rank"
        loading={false}
        error=""
        total={1}
        page={1}
        totalPages={1}
        onPageChange={vi.fn()}
        onToggleProduct={vi.fn()}
      />,
    );

    expect(screen.getByText('¥199')).toBeInTheDocument();
    expect(screen.getByText('50万-100万')).toBeInTheDocument();
    expect(screen.getByText('2.5万件')).toBeInTheDocument();
    expect(screen.getByText('12.6%')).toBeInTheDocument();
    expect(screen.queryByText('已采集达人')).not.toBeInTheDocument();
    expect(screen.queryByText('采集视频播放量')).not.toBeInTheDocument();
    expect(screen.getByTestId('product.score.p1')).toHaveTextContent('待补数据');
    expect(screen.queryByTestId('product.video-score.p1')).not.toBeInTheDocument();
    expect(screen.getByTestId('product.score.p1')).toHaveAttribute('title', expect.stringContaining('加权综合得分'));
    expect(screen.getByTestId('product.score.p1')).not.toHaveTextContent('商品评分');
    expect(screen.getByTestId('product.score.p1')).not.toHaveTextContent('短视频评分');
    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('已采集达人').parentElement).toHaveTextContent('2');
    expect(dialog.getByText('采集视频播放量').parentElement).toHaveTextContent('≥1800万');
  });

  it('点击卡片勾选或取消，标题、图片和详情按钮只打开详情，不误触选择', () => {
    const onToggleProduct = vi.fn();
    const product: Product = {
      id: 'p-detail', name: '可查看详情的商品', category: '数码', subcategory: '智能设备', leafCategory: '',
      price: 99, gmv: 120000, sales: 300, growth: null, conversionRate: 8.5,
      imageUrl: 'https://example.com/product.webp', score: 0,
      metadata: { brand: '示例品牌', productUrl: 'https://example.com/product', shortVideoSalesAmountRaw: '10万+' },
    };
    function InteractiveGrid() {
      const [selected, setSelected] = useState<string[]>([]);
      return <ProductGrid products={[product]} selectedProductIds={selected} period="近30天" leaderboard="rank"
        loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()}
        onToggleProduct={(id) => { onToggleProduct(id); setSelected((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]); }} />;
    }
    render(<InteractiveGrid />);
    const card = screen.getByTestId('product.card.p-detail');
    const select = screen.getByTestId('product.select.p-detail');
    const detail = within(card).getByRole('button', { name: '详情' });
    const score = screen.getByTestId('product.score.p-detail');
    expect(detail.nextElementSibling).toBe(score);
    expect(score).toHaveTextContent('加权综合得分0');
    expect(select).toHaveAttribute('aria-pressed', 'false');

    const title = within(card).getByRole('button', { name: product.name });
    expect(title).toHaveClass('product-title-trigger');
    expect(title).toHaveAttribute('type', 'button');
    expect(title).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(title);
    expect(screen.getByRole('dialog')).toHaveTextContent('商品详情');
    expect(onToggleProduct).not.toHaveBeenCalled();
    expect(select).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: '关闭商品详情' }));
    fireEvent.click(card);
    expect(card).toHaveClass('checked');
    expect(select).toHaveAttribute('aria-pressed', 'true');
    expect(onToggleProduct).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(card);
    expect(card).not.toHaveClass('checked');
    expect(select).toHaveAttribute('aria-pressed', 'false');
    expect(onToggleProduct).toHaveBeenCalledTimes(2);

    fireEvent.click(within(card).getByRole('img', { name: product.name }));
    expect(screen.getByRole('dialog')).toHaveTextContent('商品详情');
    expect(screen.getByRole('dialog')).toHaveTextContent('示例品牌');
    expect(screen.getByRole('dialog')).toHaveTextContent('10万+');
    expect(screen.getByRole('link', { name: '打开商品链接' })).toHaveAttribute('href', 'https://example.com/product');
    expect(onToggleProduct).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '关闭商品详情' }));
    fireEvent.click(select);
    expect(onToggleProduct).toHaveBeenCalledTimes(3);
    expect(card).toHaveClass('checked');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(detail);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onToggleProduct).toHaveBeenCalledTimes(3);
    expect(card).toHaveClass('checked');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(score);
    expect(onToggleProduct).toHaveBeenCalledTimes(4);
    expect(card).not.toHaveClass('checked');
  });

  it('未采集主图时也能通过图片占位区域进入详情，不触发选择', () => {
    const onToggleProduct = vi.fn();
    render(<ProductGrid products={[{ id: 'no-image', name: '无主图商品', category: '家居', subcategory: '', leafCategory: '',
      price: null, gmv: null, sales: null, growth: null, conversionRate: null }]}
      selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1}
      onPageChange={vi.fn()} onToggleProduct={onToggleProduct} />);
    fireEvent.click(screen.getByRole('button', { name: '查看商品图片与详情：无主图商品' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('无主图商品');
    expect(onToggleProduct).not.toHaveBeenCalled();
  });});

describe('ProductGrid creator collection', () => {
  it('保留结算下限，且隐藏达人详情中不适用的短视频与采集指标', () => {
    render(<ProductGrid products={[{
      id:'creator-product', name:'达人新采集商品', category:'服装', subcategory:'', leafCategory:'',
      price:109, gmv:null, sales:256, growth:null, conversionRate:null, settlement:null,
      metadata:{collectionFormat:'buyin-creator-v1', dataPeriod:'近7天', settlementAmountRaw:'¥10万+',
        productExposureRaw:'9,624', creatorCount:50, declaredVideoCount:11, contentCountRaw:'62',
        rawCollection:{shopName:'采集店铺', shopScore:'87分', periodMetrics:{'7d':{settlement:'¥10万+',salesVolume:'256'},'30d':{settlement:'¥80万+',salesVolume:'9,156'}},
          videos7d:[{title:'真实原视频',videoUrl:'https://www.douyin.com/video/7683428705448968625',productSales:'5千+',productSettlement:'25万+',conversion:'7.5%~10%'},{title:'尚未采集链接的视频',creator:'真实达人',productSettlement:'10万+'}]}}
    }]} selectionMode="creator" selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
    expect(screen.getByText('¥10万+')).toBeInTheDocument();
    expect(screen.queryByText('采集视频播放量')).not.toBeInTheDocument();
    for (const label of ['商品曝光数','带货内容数','视频列表总数']) expect(screen.queryByText(label)).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByTestId('product.card.creator-product').querySelectorAll('.product-metrics > div')).toHaveLength(12);
    expect(screen.getByText('GMV').parentElement).toHaveTextContent('待补数据');
    expect(screen.getByText('暂无主图')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'详情'}));
    const detail = within(screen.getByRole('dialog'));
    expect(detail.queryByText('本次达人采集')).not.toBeInTheDocument();
    for (const label of ['商品曝光数（非视频播放量）', '带货内容数', '视频列表总数', '视频商品销量']) {
      expect(detail.queryByText(label)).not.toBeInTheDocument();
    }
    expect(detail.queryByRole('link', { name: '查看原视频：真实原视频' })).not.toBeInTheDocument();
    for (const label of ['品牌', '短视频销售额', '短视频成交均价', '短视频近30天销售占比', '采集视频播放量']) {
      expect(detail.queryByText(label, { exact: true })).not.toBeInTheDocument();
    }
    for (const heading of ['短视频成交趋势', '采集信息']) {
      expect(detail.queryByRole('heading', { name: heading })).not.toBeInTheDocument();
    }
    expect(detail.getByText('数据来源')).toBeInTheDocument();
    expect(detail.getByText('结算金额').parentElement).toHaveTextContent('¥10万+');
  });
});


describe('ProductGrid collection completeness', () => {
  it('展示已采集的双佣金和结算下限，保留零值并暂时隐藏原始字段', () => {
    const original = {sourceProductId:'source-123', commissionRate:'双佣金15%', note:'保留采集备注', promoterCount:'2178', periodMetrics:{'30d':{settlement:'¥80万+',salesVolume:'9,156',promoters:'406',conversion:'5%~7.5%',contents:'527',views:'14.29万'}}};
    render(<ProductGrid products={[{
      id:'complete', name:'完整采集商品', category:'家居日用', subcategory:'', leafCategory:'',
      price:13.9, gmv:null, sales:0, growth:null, conversionRate:null, settlement:null, commissionRate:null,
      metadata:{collectionFormat:'buyin-creator-v1', dataPeriod:'近7天', settlementAmountRaw:'¥20万+', commissionRateRaw:'双佣金15%', conversionRateRaw:'0~2.5%', productExposureRaw:'0', contentCountRaw:'0', declaredVideoCount:0, rawCollection:{...original,originalCollection:original}}
    }]} selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
    expect(screen.getByText('结算金额').parentElement).toHaveTextContent('¥20万+');
    expect(screen.getByText('佣金率').parentElement).toHaveTextContent('双佣金15%');
    expect(screen.getByText('销量').parentElement).toHaveTextContent('0件');
    expect(screen.getByText('转化率').parentElement).toHaveTextContent('0~2.5%');
    for (const label of ['商品曝光数','带货内容数','视频列表总数']) expect(screen.queryByText(label)).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'详情'}));
    const dialog=within(screen.getByRole('dialog'));
    for (const label of ['累计带货达人数', '商品曝光数（非视频播放量）', '带货内容数', '视频列表总数', '查看完整原始采集数据']) {
      expect(dialog.queryByText(label)).not.toBeInTheDocument();
    }
    expect(dialog.getByText('佣金率').parentElement).toHaveTextContent('双佣金15%');
    expect(dialog.getByText('销量').parentElement).toHaveTextContent('0件');
    expect(dialog.getByText('结算金额').parentElement).toHaveTextContent('¥20万+');
    expect(original.note).toBe('保留采集备注');
  });
});

describe('ProductGrid settlement scoring status', () => {
 it('区分已采结算下限与真正缺失数据，展示双周期原值而不伪造周月占比', () => {
  render(<ProductGrid products={[{
   id:'precision',name:'已采双周期商品',category:'家居',subcategory:'',leafCategory:'',price:49,gmv:null,sales:100,growth:null,conversionRate:null,score:null,
   metadata:{collectionFormat:'buyin-creator-v1',rawCollection:{periodMetrics:{'7d':{settlement:'¥20万+'},'30d':{settlement:'¥120万+'}}},
    scoring:{nonExactFields:['recentMonthSettlementWan','recentWeekSettlementWan'],missingFields:['totalPlayCountK','categoryEfficiencyRank'],recentWeekShare:null}}
  }]} selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
  const badge=screen.getByTestId('product.score.precision');
  expect(badge).toHaveAttribute('title',expect.stringContaining('采集金额：近30天 ¥120万+；近7天 ¥20万+'));
  expect(badge).toHaveAttribute('title',expect.stringContaining('已采集但缺少精确值：近30天结算金额、近7天结算金额'));
  expect(badge).toHaveAttribute('title',expect.stringContaining('未采集/不可用输入：总播放量、行业内效率排名'));
  expect(badge.getAttribute('title')).not.toContain('缺少输入：近一月结算金额');
  fireEvent.click(screen.getByRole('button',{name:'详情'}));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.queryByText('评分依据与数据状态')).not.toBeInTheDocument();
  expect(dialog.queryByText(/已采集但缺少精确值：近30天/)).not.toBeInTheDocument();
  expect(badge).toHaveAttribute('title', expect.stringContaining('不能直接当作精确金额'));
 });
});

describe('ProductGrid lower-bound scoring estimates', () => {
 it('显示已采用的结算下限、估算占比及仍缺少的独立评分输入', () => {
  render(<ProductGrid products={[{
   id:'estimated',name:'按下限估算商品',category:'家居',subcategory:'',leafCategory:'',price:49,gmv:null,sales:100,growth:null,conversionRate:null,score:null,
   metadata:{collectionFormat:'buyin-creator-v1',rawCollection:{periodMetrics:{'7d':{settlement:'¥60万+'},'30d':{settlement:'¥200万+'}}},
    scoring:{settlementCalculationMode:'lower_bound',estimatedFields:['recentMonthSettlementWan','recentWeekSettlementWan'],missingFields:['totalPlayCountK','categoryEfficiencyRank'],recentWeekShare:0.3,recentMonthSettlementScore:55,recentWeekShareScore:60}}
  }]} selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
  const badge=screen.getByTestId('product.score.estimated');
  expect(badge.querySelector('small')).toHaveTextContent(/^加权综合得分$/);
  expect(badge).toHaveTextContent('待补数据');
  expect(badge).toHaveAttribute('title',expect.stringContaining('采集金额：近30天 ¥200万+；近7天 ¥60万+'));
  expect(badge).toHaveAttribute('title',expect.stringContaining('按下限估算：近30天结算金额、近7天结算金额'));
  expect(badge).toHaveAttribute('title',expect.stringContaining('近30天：55分；周/月占比（估算）：30.0%，60分'));
  expect(badge).toHaveAttribute('title',expect.stringContaining('不代表真实值或排名下限'));
  expect(badge.getAttribute('title')).not.toContain('已采集但缺少精确值');
  fireEvent.click(screen.getByRole('button',{name:'详情'}));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.queryByText('评分依据与数据状态')).not.toBeInTheDocument();
  expect(dialog.queryByText(/按下限估算：近30天/)).not.toBeInTheDocument();
 });
});

const referenceProduct = {
  id: 'reference-row', name: '截图布局商品', category: '食品饮料', subcategory: '方便食品', leafCategory: '方便面',
  price: 79, gmv: 416000, sales: 5266, settlement: 341000, commissionRate: 5.1, growth: 8.9, conversionRate: 4.9, score: 66.5,
  metadata: { brand: '示例品牌', rank: 2, recentMonthSettlementWan: 300, collectionBatchAt: '2026-10-15T03:04:05.000Z', collectionRunId: 'batch-one', scoringUpdatedAt: '2026-10-16T01:02:03.000Z', scoringIndustry: '食品饮料',
    rawCollection: { periodMetrics: { '7d': { settlement: '¥195万' }, '30d': { settlement: '300万元' } } },
    scoring: { recentWeekShare: 0.65, recentWeekShareScore: 100, categorySettlementPerThousandPlays: 200, categoryEfficiencyRank: 11, categoryEfficiencyScore: 50 } },
};

function renderReference(product: Product = referenceProduct, period = '近7天') {
  return render(<ProductGrid products={[product]} selectedProductIds={[]} period={period} leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
}

describe('ProductGrid reference-style rows', () => {
  it.each([8.9, -8.9, 0, null])('增长率为 %s 时，卡片与详情都不展示该字段', (growth) => {
    renderReference({ ...referenceProduct, growth });
    expect(screen.queryByText('增长率', { exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    expect(within(screen.getByRole('dialog')).queryByText('增长率', { exact: true })).not.toBeInTheDocument();
  });
  it('展示六个基础指标和六个评分指标，隐藏增长率并区分来源排名与效率排名', () => {
    renderReference();
    const card = screen.getByTestId('product.card.reference-row');
    const primary = within(card.querySelector('.product-primary-metrics') as HTMLElement);
    const scoring = within(screen.getByTestId('product.scoring-metrics.reference-row'));
    expect(card).toHaveClass('product-list-card');
    expect(card.querySelectorAll('.product-primary-metrics > div')).toHaveLength(6);
    expect(card.querySelectorAll('.product-scoring-metrics > div')).toHaveLength(6);
    for (const [label, value] of [['主图/价格','79元'], ['GMV','41.6万元'], ['销量','5,266件'], ['结算金额','34.1万元'], ['佣金率','5.1%'], ['转化率','4.9%']]) {
      expect(primary.getByText(label).parentElement).toHaveTextContent(value);
    }
    for (const [label, value] of [['近月结算金额','300万元'], ['近周占比','65%'], ['近周占比得分','100'], ['千次播放结算金额','200元'], ['行业内效率排名','第11名'], ['千次播放结算得分','50']]) {
      expect(scoring.getByText(label).parentElement).toHaveTextContent(value);
    }
    expect(screen.getByLabelText('当前榜单第2名')).toHaveTextContent('2');
    expect(screen.getByTestId('product.score.reference-row')).toHaveTextContent('66.5');
    expect(scoring.getByText('行业内效率排名').parentElement).toHaveAttribute('title', expect.stringContaining('所属行业：食品饮料'));
    expect(scoring.getByText('行业内效率排名').parentElement).toHaveAttribute('title', expect.stringContaining('搜索、筛选和翻页不改变名次'));
    expect(scoring.getByText('千次播放结算得分').parentElement).toHaveAttribute('title', expect.stringContaining('行业内效率排名'));
    expect(screen.getByTestId('product.score.reference-row')).toHaveAttribute('title', expect.stringContaining('全部行业展示已有行业分数'));
    expect(within(card).getByText('2026-10-16 09:02:03')).toHaveAttribute('dateTime', '2026-10-16T01:02:03.000Z');
    expect(primary.queryByText('增长率')).not.toBeInTheDocument();
    expect(primary.queryByText('+8.9%')).not.toBeInTheDocument();
  });

  it('保留真实零值，隐藏负增长，缺失评分输入不使用其他字段替代', () => {
    renderReference({ ...referenceProduct, gmv: 0, sales: 0, settlement: 0, commissionRate: 0, growth: -8.9, conversionRate: 0, score: 0,
      metadata: { ...referenceProduct.metadata, scoring: { ...referenceProduct.metadata.scoring, recentWeekShare: 0, recentWeekShareScore: 0, categorySettlementPerThousandPlays: 0, categoryEfficiencyScore: 0 } } });
    expect(screen.getByText('GMV').parentElement).toHaveTextContent('0元');
    expect(screen.getByText('销量').parentElement).toHaveTextContent('0件');
    expect(screen.getByText('结算金额').parentElement).toHaveTextContent('0元');
    expect(screen.getByText('近周占比').parentElement).toHaveTextContent('0%');
    expect(screen.getByText('千次播放结算金额').parentElement).toHaveTextContent('0元');
    expect(screen.queryByText('-8.9%')).not.toBeInTheDocument();
    expect(screen.getByTestId('product.score.reference-row')).toHaveTextContent('0');
  });

  it('切换展示周期不改变近月评分口径，数值不显示估算后缀而保留悬浮说明', () => {
    renderReference({ ...referenceProduct, metadata: { ...referenceProduct.metadata,
      rawCollection: { periodMetrics: { '7d': { settlement: '¥60万+' }, '30d': { settlement: '¥200万+' } } },
      scoring: { ...referenceProduct.metadata.scoring, settlementCalculationMode: 'lower_bound', estimatedFields: ['recentMonthSettlementWan', 'recentWeekSettlementWan'], recentWeekShare: 0.3, recentWeekShareScore: 60 } } }, '近30天');
    expect(screen.getByText('近月结算金额').parentElement).toHaveTextContent('¥200万+');
    expect(screen.getByText('近周占比').parentElement).toHaveTextContent('30%');
    expect(screen.getByText('近周占比得分').parentElement).toHaveTextContent('60');
    expect(screen.getByText('近周占比').parentElement).toHaveAttribute('title', expect.stringContaining('不代表真实占比或占比下限'));
    expect(screen.getByTestId('product.card.reference-row').textContent).not.toContain('（估算）');
  });

  it('估算GMV在卡片与详情中明确标注，同时保留来源与金额口径', () => {
    renderReference({ ...referenceProduct, metadata: { ...referenceProduct.metadata,
      gmvCalculationMode: 'settlement_div_commission_estimate', rawCollection: {},
      scoring: { ...referenceProduct.metadata.scoring, estimatedFields: ['recentMonthSettlementWan', 'recentWeekSettlementWan', 'categorySettlementWan'] } } });
    const card = screen.getByTestId('product.card.reference-row');
    expect(card.textContent).toContain('GMV（估算）');
    for (const [label, value] of [['GMV（估算）', '41.6万元'], ['近月结算金额', '300万元'], ['近周占比', '65%'], ['近周占比得分', '100'], ['千次播放结算金额', '200元'], ['行业内效率排名', '第11名'], ['千次播放结算得分', '50']]) {
      expect(within(card).getByText(label).parentElement).toHaveTextContent(label + value);
    }
    expect(within(card).getByText('GMV（估算）').parentElement).toHaveAttribute('title', expect.stringContaining('仅为估算GMV'));
    expect(screen.getByTestId('product.score.reference-row')).toHaveTextContent('加权综合得分66.5');
    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('按结算金额与佣金率估算，非平台成交GMV');
    expect(within(dialog).getByText('GMV（估算）').parentElement).toHaveTextContent('GMV（估算）41.6万元');
    expect(within(dialog).getByText('加权综合得分').parentElement).toHaveTextContent('加权综合得分66.5');
    expect(within(dialog).getByText('行业内效率排名').parentElement).toHaveTextContent('第11名');
    expect(within(dialog).getByText('采集批次时间（北京时间）').parentElement).toHaveTextContent('2026-10-15 11:04:05');
    expect(within(dialog).getByText('采集批次 ID').parentElement).toHaveTextContent('batch-one');
    expect(within(dialog).getByText('评分更新时间（北京时间）').parentElement).toHaveTextContent('2026-10-16 09:02:03');
  });

  it('没有采集数据时明确显示待补，主图加载失败时显示占位', () => {
    const product = { ...referenceProduct, imageUrl: 'https://example.com/broken.png', gmv: null, growth: null, score: null,
      metadata: { observedPlayCountK: 10000, productExposureRaw: '100万', videoScoring: { total: 95 } } };
    render(<ProductGrid products={[product]} selectedProductIds={[]} period="近7天" leaderboard="rank" loading={false} error="" total={1} page={1} totalPages={1} onPageChange={vi.fn()} onToggleProduct={vi.fn()} />);
    expect(screen.getByText('GMV').parentElement).toHaveTextContent('待补数据');
    expect(screen.getByTestId('product.score.reference-row')).toHaveTextContent('待补数据');
    expect(within(screen.getByTestId('product.scoring-metrics.reference-row')).getAllByText('待补数据')).toHaveLength(6);
    fireEvent.error(screen.getByRole('img', { name: product.name }));
    expect(screen.getByText('主图加载失败')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
