import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Database, TriangleAlert } from 'lucide-react';
import type { BuyinVideoDiagnostic } from '../../features/workspace/types';
import './buyin-management.css';

export function BuyinCollectionToolbar({status, tone, progress, children}: {
  status?: string | null; tone: string; progress?: string; children: ReactNode;
}) {
  return <section className="buyin-management-section buyin-collection-toolbar" aria-label="数据采集管理">
    <div className="buyin-management-row">
      <div className="buyin-management-heading">
        <div className="buyin-management-title"><Database size={17} aria-hidden="true" /><h3>数据采集</h3>
          {status && <span className={`status ${tone}`}>{status}</span>}
        </div>
        {progress && <p className="buyin-management-caption">{progress}</p>}
      </div>
      <div className="buyin-management-actions">{children}</div>
    </div>
  </section>;
}

export function BuyinCollectionNotice({message, title, diagnostics}: {
  message?: string | null; title: string; diagnostics?: BuyinVideoDiagnostic[];
}) {
  return <div className="buyin-collection-notice" role="alert">
    <TriangleAlert size={16} aria-hidden="true" />
    <details><summary>{title}<span className="buyin-notice-detail-label">错误详情{diagnostics?.length ? ` · ${diagnostics.length} 条视频` : ''}</span></summary>
      {message && <pre>{message}</pre>}
      {!!diagnostics?.length && <VideoDiagnostics items={diagnostics} />}
    </details>
  </div>;
}

function VideoDiagnostics({ items }: { items: BuyinVideoDiagnostic[] }) {
  const [page, setPage] = useState(0);
  const size = 20;
  const total = Math.ceil(items.length / size);
  const current = Math.min(page, total - 1);
  return <>
    <ul className="buyin-video-diagnostics" aria-label="原视频失败诊断">
      {items.slice(current * size, (current + 1) * size).map(item => <li key={`${item.productId}/${item.videoId}`}>
        <strong>{item.stage}：{item.conclusion}</strong>
        <p>商品 {item.productId} · 视频 {item.videoId} · <code>{item.code}</code></p>
        <p>排查：{item.check}</p>
        {item.evidence && <p><code>{Object.entries(item.evidence).map(([key, value]) => `${key}=${value}`).join(' · ')}</code></p>}
      </li>)}
    </ul>
    {total > 1 && <div className="buyin-diagnostic-pagination">
      <button type="button" className="btn outline" aria-label="上一页诊断" title="上一页诊断" disabled={current === 0} onClick={() => setPage(current - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
      <span aria-live="polite">{current + 1} / {total} 页</span>
      <button type="button" className="btn outline" aria-label="下一页诊断" title="下一页诊断" disabled={current + 1 === total} onClick={() => setPage(current + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
    </div>}
  </>;
}
