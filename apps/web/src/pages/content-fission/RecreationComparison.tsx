import { useRef, useState } from 'react';
import { ChevronDown, Columns2, Download } from 'lucide-react';
import type { RecreationPolicy } from '../../app/types';
import { saveExport } from '../../services/fission-export';
import type { StoryboardDetail } from './FissionTasks';
import { recreationStrategyLabels } from './recreation-strategies';
import { recreationComparisonRows, recreationComparisonText, recreationShotSummary } from './recreation-comparison';
import { RecreationScriptReview } from './RecreationScriptReview';
import './recreation-comparison.css';

type Props = { bundle: StoryboardDetail; scriptPolicy?: RecreationPolicy; notes: string[]; position: number };

export function RecreationComparison({ bundle, scriptPolicy, notes, position }: Props) {
  const [selected, setSelected] = useState({ left: 0, right: 1 });
  const comparisonBody = useRef<HTMLDivElement>(null);
  const variants = bundle.variants ?? [bundle];
  if (variants.length < 2) return null;
  const left = Math.min(selected.left, variants.length - 1);
  const candidate = Math.min(selected.right, variants.length - 1);
  const right = candidate !== left ? candidate : left === 0 ? 1 : 0;
  const rows = recreationComparisonRows(variants[left], variants[right]);
  const label = (index: number) => '第 ' + (index + 1) + ' 版 · 脚本策略：' + recreationStrategyLabels[scriptPolicy?.variants[index] ?? 'structure'];
  const exportNotes = [...notes, ...[left, right].map(index => label(index) + ' · ' + recreationShotSummary(variants[index].shots))];
  return <details className="recreation-comparison">
    <summary><Columns2 size={17} aria-hidden="true"/>版本对照<span>{variants.length} 版已有脚本</span><ChevronDown size={16} aria-hidden="true"/></summary>
    <section aria-label="版本对照内容">
      {notes.length > 0 && <p className="recreation-comparison-notes" role="status">{notes.join('；')}</p>}
      <RecreationScriptReview variants={variants} scriptPolicy={scriptPolicy} notes={notes} position={position} onCompare={(a, b, field) => {
        setSelected({ left: a, right: b });
        const target = comparisonBody.current?.querySelector<HTMLElement>('[aria-label="' + field + '对照"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: 'start' });
      }}/>
      <div className="recreation-comparison-tools">
        <label>对照基准版本<select className="ui-select" aria-label="对照基准版本" value={left} onChange={event => {
          const next = Number(event.target.value);
          setSelected({ left: next, right: next === right ? left : right });
        }}>{variants.map((_, index) => <option key={index} value={index}>第 {index + 1} 版</option>)}</select></label>
        <label>对照比较版本<select className="ui-select" aria-label="对照比较版本" value={right} onChange={event => setSelected({ left, right: Number(event.target.value) })}>
          {variants.map((_, index) => <option key={index} value={index} disabled={index === left}>第 {index + 1} 版</option>)}
        </select></label>
        <button type="button" className="btn outline" onClick={() => saveExport(new Blob([recreationComparisonText(rows, label(left), label(right), exportNotes)], { type: 'text/plain;charset=utf-8' }), '版本对照_素材' + (position + 1) + '_' + (left + 1) + '与' + (right + 1) + '.txt')}><Download size={16} aria-hidden="true"/>导出本次对照</button>
      </div>
      <div className="recreation-comparison-columns recreation-comparison-head">{[left, right].map(index => <div key={index}>
        <strong>第 {index + 1} 版</strong><span>脚本策略：{recreationStrategyLabels[scriptPolicy?.variants[index] ?? 'structure']}</span>
        <small>{recreationShotSummary(variants[index].shots)}</small>
      </div>)}</div>
      <div ref={comparisonBody}>{rows.map(row => <section className="recreation-comparison-row" key={row.label} aria-label={row.label + '对照'} tabIndex={-1}>
        <h4>{row.label}<span data-status={row.status}>{row.status}</span></h4>
        <div className="recreation-comparison-columns">{[row.left, row.right].map((values, side) => <div key={side} aria-label={'第 ' + ([left, right][side] + 1) + ' 版' + row.label}>
          {values.length ? values.map((value, index) => <p key={index}>{values.length > 1 && <small>镜头 {index + 1}</small>}{value || '未填写'}</p>) : <p>未填写</p>}
        </div>)}</div>
      </section>)}</div>
    </section>
  </details>;
}
