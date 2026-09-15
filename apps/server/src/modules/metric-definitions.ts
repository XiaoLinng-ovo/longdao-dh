export type MetricFreshness = 'realtime' | 'delayed' | 'estimated';

export type MetricDefinition = {
  key: string;
  name: string;
  formula: string;
  unit: string;
  period: string;
  source: string;
  timezone: string;
  currency: string;
  attributionWindow: string;
  dedupRule: string;
  refundHandling: string;
  freshness: MetricFreshness;
};

const base = {
  timezone: 'Asia/Shanghai',
  currency: 'CNY',
  dedupRule: 'orders 内部订单为 GMV 准源，按 order_id 去重',
  refundHandling: '已退款订单从净 GMV 中扣除',
  freshness: 'delayed' as const,
};

export const metricDefinitions: MetricDefinition[] = [
  {
    ...base,
    key: 'overall_roi',
    name: '整体 ROI',
    formula: '归因 GMV / 广告消耗',
    unit: 'ratio',
    period: '7d / 30d',
    source: 'attribution_records + campaigns.spend',
    attributionWindow: '点击 7 天、曝光 1 天',
  },
  {
    ...base,
    key: 'content_conversion_rate',
    name: '内容转化率',
    formula: '成交订单 / 视频点击',
    unit: 'percent',
    period: '7d / 30d',
    source: 'orders + video_materials.views',
    attributionWindow: '点击 7 天',
  },
  {
    ...base,
    key: 'budget_usage_rate',
    name: '预算使用率',
    formula: '已消耗 / 总预算',
    unit: 'percent',
    period: '计划生命周期',
    source: 'campaigns.spend + campaigns.total_budget',
    attributionWindow: '计划周期',
  },
  {
    ...base,
    key: 'material_output_efficiency',
    name: '素材产出效率',
    formula: '有效素材数 / 生成任务数',
    unit: 'ratio',
    period: '7d / 30d',
    source: 'video_materials + generation_tasks',
    attributionWindow: '任务创建周期',
  },
];

const REALTIME_MS = 5 * 60 * 1000;
const DELAYED_MS = 24 * 60 * 60 * 1000;

export function metricFreshness(updatedAt: Date | string | null | undefined, now: Date = new Date()): MetricFreshness {
  if (!updatedAt) return 'estimated';
  const ts = typeof updatedAt === 'string' ? new Date(updatedAt) : updatedAt;
  if (Number.isNaN(ts.getTime())) return 'estimated';
  const age = now.getTime() - ts.getTime();
  if (age < REALTIME_MS) return 'realtime';
  if (age <= DELAYED_MS) return 'delayed';
  return 'estimated';
}

export function netGmv(gmv: number, refund: number): number {
  return Math.max(0, gmv - refund);
}

export function moneyMinor(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100);
}
