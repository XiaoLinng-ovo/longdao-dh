import { CircleCheck, Link2, RefreshCw, TriangleAlert, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { BuyinConnection } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';

type BuyinConnectionApi = {
  get(): Promise<BuyinConnection>;
  authorize(): Promise<{ authorizationUrl: string }>;
  verify(): Promise<BuyinConnection>;
  disconnect(): Promise<{ status: 'disconnected'; upstreamRevoked?: boolean }>;
};

export interface BuyinConnectionPanelProps {
  role?: string | null;
  api?: BuyinConnectionApi;
}

function connectionApi(): BuyinConnectionApi | undefined {
  return (apiClient as typeof apiClient & { buyinConnection?: BuyinConnectionApi }).buyinConnection;
}

function stateText(connection: BuyinConnection | undefined) {
  if (!connection || connection.status === 'disconnected') return '未连接';
  if (connection.status === 'connected') return '已连接';
  if (connection.status === 'permission_missing') return '权限不足';
  if (connection.status === 'expired') return '授权已过期';
  if (connection.status === 'refresh_failed') return '连接异常';
  return '等待授权';
}

function formattedTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
}

export function BuyinConnectionPanel({ role, api: injectedApi }: BuyinConnectionPanelProps) {
  const allowed = role === 'tenant_admin' || role === 'platform_admin';
  const api = injectedApi ?? connectionApi();
  const [connection, setConnection] = useState<BuyinConnection>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [callbackMessage, setCallbackMessage] = useState('');
  const active = useRef(false);

  useEffect(() => {
    if (!allowed || !api) return;
    active.current = true;
    let cancelled = false;
    setLoading(true);
    void api.get().then(result => {
      if (!cancelled) { setConnection(result); setError(''); }
    }).catch(cause => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : '百应连接状态暂时无法读取');
    }).finally(() => { if (!cancelled) setLoading(false); });
    const url = new URL(window.location.href);
    const result = url.searchParams.get('buyin');
    if (result) {
      setCallbackMessage(result === 'error' ? '百应授权未完成' : result === 'permission_missing' ? '授权完成，但缺少商品检索权限' : '百应授权已返回，正在确认连接');
      url.searchParams.delete('buyin');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
    return () => { cancelled = true; active.current = false; };
  }, [allowed, api]);

  if (!allowed || !api) return null;

  const connect = async () => {
    setLoading(true); setError(''); setCallbackMessage('');
    try {
      const result = await api.authorize();
      if (!active.current) return;
      window.location.assign(result.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法发起百应授权');
      setLoading(false);
    }
  };
  const verify = async () => {
    setLoading(true); setError('');
    try { setConnection(await api.verify()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '百应连接验证失败'); }
    finally { setLoading(false); }
  };
  const disconnect = async () => {
    setLoading(true); setError('');
    try {
      const result = await api.disconnect();
      setConnection({ status: 'disconnected' });
      setConfirmingDisconnect(false);
      if (result.upstreamRevoked === false) setCallbackMessage('本地连接已解除，请同时在百应账号授权管理中确认取消授权');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '解除百应连接失败'); }
    finally { setLoading(false); }
  };

  const connected = connection?.status === 'connected';
  const hasConnection = connection && connection.status !== 'disconnected';
  const needsReconnect = connection?.status === 'permission_missing' || connection?.status === 'expired' || connection?.status === 'refresh_failed';
  return <section className="buyin-connection" aria-label="百应连接">
    <div className="buyin-connection-summary">
      <span className={`status ${connected ? 'green' : needsReconnect ? 'yellow' : ''}`}>
        {connected ? <CircleCheck size={15} aria-hidden="true" /> : needsReconnect ? <TriangleAlert size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
        {stateText(connection)}
      </span>
      {connection?.displayName && <span className="buyin-connection-subject">{connection.displayName}{connection.maskedSubjectId ? ` · ${connection.maskedSubjectId}` : ''}</span>}
      {connection?.lastVerifiedAt && <small>最近验证 {formattedTime(connection.lastVerifiedAt)}</small>}
    </div>
    <div className="buyin-connection-actions">
      {!connected && <button type="button" className="btn outline" onClick={connect} disabled={loading} data-testid="buyin.connect">
        <Link2 size={16} aria-hidden="true" />{needsReconnect ? '重新授权' : '连接百应'}
      </button>}
      {connected && <button type="button" className="icon-btn" onClick={verify} disabled={loading} title="验证连接" aria-label="验证百应连接">
        <RefreshCw size={16} aria-hidden="true" />
      </button>}
      {connected && <button type="button" className="icon-btn" onClick={connect} disabled={loading} title="重新授权" aria-label="重新授权百应">
        <Link2 size={16} aria-hidden="true" />
      </button>}
      {hasConnection && !confirmingDisconnect && <button type="button" className="icon-btn" onClick={() => setConfirmingDisconnect(true)} disabled={loading} title="解除连接" aria-label="解除百应连接">
        <Unplug size={16} aria-hidden="true" />
      </button>}
      {confirmingDisconnect && <div className="buyin-disconnect-confirm" role="group" aria-label="确认解除百应连接">
        <span>确认解除？</span>
        <button type="button" className="btn danger" onClick={disconnect} disabled={loading}>解除</button>
        <button type="button" className="btn outline" onClick={() => setConfirmingDisconnect(false)} disabled={loading}>取消</button>
      </div>}
    </div>
    {(error || callbackMessage || connection?.errorMessage) && <div className={error || connection?.errorMessage ? 'buyin-connection-message error' : 'buyin-connection-message'} role={error ? 'alert' : 'status'}>
      {error || callbackMessage || connection?.errorMessage}
    </div>}
  </section>;
}
