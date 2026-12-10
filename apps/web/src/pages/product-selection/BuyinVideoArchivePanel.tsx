import { useEffect, useRef, useState } from 'react';
import { Download, RotateCcw, Film } from 'lucide-react';
import { apiClient } from '../../services/api-client';
import { BuyinBrowserLoginPanel } from './BuyinBrowserLoginPanel';
import type { serverApi } from '../../services/server-api';
import './buyin-management.css';

type ArchiveApi = typeof serverApi.buyinVideoArchive;
export function BuyinVideoArchivePanel({role, api: injectedApi}: {role?: string | null; api?: ArchiveApi}) {
  const api = injectedApi ?? (apiClient as typeof apiClient & {buyinVideoArchive?: ArchiveApi}).buyinVideoArchive;
  const [data, setData] = useState<Awaited<ReturnType<ArchiveApi['get']>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const alive = useRef(false);
  const allowed = role === 'platform_admin';
  useEffect(() => {
    if (!allowed || !api) return;
    alive.current = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try { const value = await api.get(); if (alive.current) {setData(value); setError('');} }
      catch { if (alive.current) setError('原视频入库状态读取失败'); }
      finally {pending = false;}
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {alive.current = false; clearInterval(timer);};
  }, [allowed, api]);
  if (!allowed || !api) return null;
  const run = async (action: () => Promise<{queued: number}>) => {
    setBusy(true); setError('');
    try {
      const result = await action();
      if (alive.current) setNotice(result.queued ? `已加入 ${result.queued} 条原视频任务` : '没有新增原视频任务');
      const value = await api.get(); if (alive.current) setData(value);
    } catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : '原视频任务操作失败');}
    finally {if (alive.current) setBusy(false);}
  };
  const counts = data?.counts ?? {};
  return <section className="buyin-video-archive buyin-management-section" aria-label="历史视频入库">
    <div className="buyin-management-row">
      <div className="buyin-management-heading">
        <div className="buyin-management-title"><Film size={17} aria-hidden="true" /><h3>历史视频入库</h3></div>
        {data && <p className="buyin-management-caption" role="status">{!data.enabled ? '原视频下载服务已关闭' : !data.worker.online ? '原视频后台服务未运行' : data.worker.detail}</p>}
      </div>
      <div className="buyin-management-actions"><BuyinBrowserLoginPanel role={role} kind="video" />
      <button type="button" className="btn outline" disabled={busy || !data?.enabled} onClick={() => void run(() => api.backfill())}><Download size={16} />补下载历史视频</button>
      <button type="button" className="btn outline" disabled={busy || !data?.enabled || !counts.failed} onClick={() => void run(() => api.retry())}><RotateCcw size={16} />重试失败视频</button>
      </div>
    </div>
    <div className="buyin-archive-metrics" aria-label="原视频任务统计">
      <span>待处理 {counts.awaiting_rpa ?? 0}</span>
      <span>处理中 {(counts.downloading ?? 0) + (counts.uploading ?? 0) + (counts.verifying ?? 0)}</span>
      <span className="is-success">已入库 {counts.succeeded ?? 0}</span>
      <span className={counts.failed ? 'is-failed' : ''}>失败 {counts.failed ?? 0}</span>
      {!!counts.cancelled && <span>已跳过 {counts.cancelled}</span>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!!data?.failed.length && <details className="buyin-archive-failures"><summary>失败视频（最近 {data.failed.length} 条）</summary><ul>
      {data.failed.map(row => <li key={row.sourceId}>{row.title} · 已尝试 {row.attempts} 次 · {row.error}</li>)}
    </ul></details>}
  </section>;
}
