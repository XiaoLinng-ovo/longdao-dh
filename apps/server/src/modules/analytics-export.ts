export type AnalyticsExportItem = {
  name: string;
  status: string;
  budget: number;
  spend: number;
  gmv: number;
  roi: number;
  createdAt: string;
};

export type AnalyticsExportSummary = {
  budget: number;
  spend: number;
  gmv: number;
  roi: number;
};

export type AnalyticsExportMeta = {
  period: string;
  periodStart: string;
  periodEnd: string;
  timezone: string;
  currency: string;
  generatedAt: string;
  contentConversionRate: number;
  budgetUsageRate: number;
  materialOutputEfficiency: number;
};

export function escapeCsv(value: string | number): string {
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildAnalyticsCsv(items: AnalyticsExportItem[], summary: AnalyticsExportSummary, meta?: AnalyticsExportMeta): string {
  const lines: string[] = [];
  if (meta) {
    lines.push(['数据周期', '周期起算', '周期截止', '时区', '币种', '生成时间', '内容转化率', '预算使用率', '素材产出效率'].map(escapeCsv).join(','));
    lines.push([meta.period, meta.periodStart, meta.periodEnd, meta.timezone, meta.currency, meta.generatedAt, meta.contentConversionRate, meta.budgetUsageRate, meta.materialOutputEfficiency].map(escapeCsv).join(','));
    lines.push('');
  }
  lines.push(['计划名称', '状态', '预算(分)', '消耗(分)', 'GMV(分)', 'ROI', '创建日期'].map(escapeCsv).join(','));
  for (const item of items) {
    lines.push([item.name, item.status, item.budget, item.spend, item.gmv, item.roi, item.createdAt].map(escapeCsv).join(','));
  }
  lines.push(['合计', '', summary.budget, summary.spend, summary.gmv, summary.roi, ''].map(escapeCsv).join(','));
  return `\uFEFF${lines.join('\n')}\n`;
}
