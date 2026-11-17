export function formatCny(value: number | null | undefined, compact = true): string {
  if (value == null || !Number.isFinite(value)) return '暂无数据';
  const magnitude = Math.abs(value);
  const unit = compact && magnitude >= 100_000_000 ? 100_000_000 : compact && magnitude >= 10_000 ? 10_000 : 1;
  const suffix = unit === 100_000_000 ? '亿元' : unit === 10_000 ? '万元' : '元';
  return (value / unit).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + suffix;
}
