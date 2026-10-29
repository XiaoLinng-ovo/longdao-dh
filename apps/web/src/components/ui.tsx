import type { ReactNode } from 'react';

export function Card({ title, subtitle, children, className = '' }: { title?: string; subtitle?: string; children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>
    {title && <div className="card-header"><div><h3>{title}</h3>{subtitle && <span>{subtitle}</span>}</div></div>}
    <div className="card-body">{children}</div>
  </section>;
}

export function Stat({ label, value, trend, tone = 'red' }: { label: string; value: string; trend?: string; tone?: string }) {
  return <div className="stat-card"><div className={`stat-mark ${tone}`} /><span className="stat-label">{label}</span><strong>{value}</strong>{trend && <small>{trend}</small>}</div>;
}

export function Status({ children, tone = 'gray' }: { children: ReactNode; tone?: string }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

type FunnelStage = { label: string; value: number; color: string };

const toneFromColor = (color: string): string =>
  color === '#fe2c55' ? 'red' : color === '#ff8a00' ? 'orange' : color === '#2563eb' ? 'blue' : color === '#00b853' ? 'green' : 'blue';

export function Funnel({ stages }: { stages?: FunnelStage[] } = {}) {
  const rows = (stages && stages.length > 0 ? stages : [
    { label: '曝光', value: 100, color: '#fe2c55' },
    { label: '点击', value: 64, color: '#ff8a00' },
    { label: '加购', value: 38, color: '#2563eb' },
    { label: '成交', value: 22, color: '#00b853' },
  ]).map((stage) => ({
    label: stage.label,
    value: Math.max(0, Math.min(100, stage.value)),
    tone: toneFromColor(stage.color),
  }));
  return <div className="funnel">{rows.map((row) => <div className="funnel-row" key={row.label}><span>{row.label}</span><div><i className={row.tone} style={{ width: `${row.value}%` }} /><b>{row.value}%</b></div></div>)}</div>;
}

type TrendPoint = { label: string; value: number };
type TrendSeries = { label: string; points: TrendPoint[]; color: string };

export function TrendChart({ series }: { series?: TrendSeries } = {}) {
  const points = series && series.points.length > 1
    ? series.points.map((point) => Math.max(0, Math.min(100, point.value)))
    : [42, 48, 46, 61, 58, 72, 68, 82, 76, 91, 88, 100];
  const labels = series && series.points.length > 1
    ? series.points.map((point) => point.label)
    : ['05-01', '05-08', '05-15', '05-22', '05-30'];
  const step = 100 / Math.max(1, points.length - 1);
  return <div className="chart">
    <div className="chart-y"><span>100</span><span>75</span><span>50</span><span>25</span><span>0</span></div>
    <div className="line-chart">
      {points.map((point, index) => <span key={index} style={{ left: `${index * step}%`, bottom: `${point}%` }} />)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="GMV趋势">
        <polyline points={points.map((point, index) => `${index * step},${100 - point}`).join(' ')} fill="none" stroke="#fe2c55" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
    <div className="chart-x">{labels.map((label) => <span key={label}>{label}</span>)}</div>
  </div>;
}
