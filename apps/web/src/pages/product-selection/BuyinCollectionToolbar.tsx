import type { ReactNode } from 'react';
import { Database, TriangleAlert } from 'lucide-react';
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

export function BuyinCollectionNotice({message, title}: {message: string; title: string}) {
  return <div className="buyin-collection-notice" role="alert">
    <TriangleAlert size={16} aria-hidden="true" />
    <details><summary>{title}<span className="buyin-notice-detail-label">错误详情</span></summary>
      <pre>{message}</pre>
    </details>
  </div>;
}
