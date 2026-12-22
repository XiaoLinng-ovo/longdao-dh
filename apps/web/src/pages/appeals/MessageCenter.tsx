import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight, CheckCheck, Inbox } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { appealsApi } from '../../services/appeals-api';
import { prepareWorkflowLeave } from '../../services/workflow-leave-guard';
import './appeals.css';

const MESSAGE_PAGE_SIZE = 20;

export function NotificationInbox({ compact = false, onOpen }: { compact?: boolean; onOpen?: () => void }) {
  const { session, mode } = useAuthSession();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ['notifications', session?.id, page, filter],
    queryFn: () => appealsApi.notifications(page, filter),
    enabled: mode === 'server' && Boolean(session?.id),
    refetchInterval: 15000,
  });

  async function read(id?: string, appealId?: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (appealId) await prepareWorkflowLeave();
      await appealsApi.read(id);
      await client.invalidateQueries({ queryKey: ['notifications'] });
      if (appealId) {
        onOpen?.();
        navigate('/appeals/' + appealId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '消息操作失败');
    } finally {
      setBusy(false);
    }
  }

  const destination = compact ? '/messages' : '/appeals';
  const link = (
    <Link
      className={compact ? undefined : 'btn outline small message-center-link'}
      to={destination}
      onClick={event => {
        event.preventDefault();
        void prepareWorkflowLeave().then(() => {
          onOpen?.();
          navigate(destination);
        }).catch(cause => setError(cause instanceof Error ? cause.message : '页面切换失败'));
      }}
    >
      {compact ? '全部消息' : <>我的申诉 <ArrowUpRight size={15} aria-hidden="true" /></>}
    </Link>
  );
  const items = compact ? query.data?.items.slice(0, 5) : query.data?.items;
  const matchingTotal = filter === 'unread' ? query.data?.unread : query.data?.total;
  const hasNextPage = page * MESSAGE_PAGE_SIZE < (matchingTotal ?? 0);
  const empty = Boolean(query.data && !items?.length);
  const feedback = <>
    {query.isPending && mode === 'server' && <p role="status">正在读取消息…</p>}
    {query.isError && <p role="alert">{query.error.message}<button type="button" className="btn outline small" onClick={() => void query.refetch()}>重试</button></p>}
    {error && <p role="alert">{error}</p>}
  </>;
  const messages = (
    <div className="appeal-messages">
      {items?.map(item => (
        <button
          type="button"
          key={item.id}
          className={'appeal-message' + (!item.readAt ? ' unread' : '')}
          disabled={busy}
          onClick={() => void read(item.id, item.appealId)}
        >
          <strong>{!item.readAt && (compact ? '未读 · ' : <span className="message-center-item-badge">未读</span>)}{item.title}</strong>
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN')}</time>
        </button>
      ))}
    </div>
  );

  if (compact) return <>
    <header className="appeal-message-heading">
      <strong>消息通知{query.data ? ' · 未读 ' + query.data.unread : ''}</strong>{link}
    </header>
    {feedback}
    {messages}
    {empty && <p>暂无消息</p>}
  </>;

  return (
    <section className="message-center" aria-labelledby="message-center-list-title">
      <header className="message-center-summary">
        <div className="message-center-heading">
          <h1 id="message-center-list-title">消息列表</h1>
          {query.data && <span className="message-center-count" data-unread={query.data.unread > 0}>未读 {query.data.unread}</span>}
        </div>
        {link}
      </header>
      <div className="message-center-panel">
        <div className="message-center-toolbar">
          <label>
            <span>消息筛选</span>
            <select value={filter} onChange={event => { setFilter(event.target.value); setPage(1); }}>
              <option value="all">全部</option>
              <option value="unread">未读</option>
              <option value="appeal">申诉</option>
            </select>
          </label>
          <button type="button" className="btn outline small" disabled={busy || !query.data?.unread} onClick={() => void read()}>
            <CheckCheck size={16} aria-hidden="true" />全部已读
          </button>
        </div>
        {feedback}
        {items?.length ? messages : null}
        {empty && <div className="message-center-empty">
          <span className="message-center-empty-icon"><Inbox size={25} aria-hidden="true" /></span>
          <p>{filter === 'unread' ? '暂无未读消息' : '暂无消息'}</p>
        </div>}
        {query.data && (page > 1 || hasNextPage) && <footer className="message-center-pagination">
          <button type="button" className="btn outline small" disabled={page === 1} onClick={() => setPage(p => p - 1)}>上一页</button>
          <span>第 {page} 页</span>
          <button type="button" className="btn outline small" disabled={!hasNextPage} onClick={() => setPage(p => p + 1)}>下一页</button>
        </footer>}
      </div>
    </section>
  );
}

export function MessageCenter() {
  return <NotificationInbox />;
}
