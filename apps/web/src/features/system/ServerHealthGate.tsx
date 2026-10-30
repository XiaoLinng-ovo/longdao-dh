import { OperationProgress } from '../../components/OperationProgress';
import { useCallback, useEffect, useState, type PropsWithChildren } from 'react';
import { apiBaseUrl, apiMode } from '../../services/api-config';
import { checkServerHealth, type ServerHealth } from './server-health';

type GateStatus = 'checking' | 'healthy' | 'blocked';

/**
 * server 模式启动闸门。
 *
 * 健康检查失败时展示明确的阻断态和修复提示，绝不静默降级到 mock 数据。
 * 这样运营看到的每一个数字要么来自真实后端，要么页面直接报错。
 */
export function ServerHealthGate({ children }: PropsWithChildren) {
  const [status, setStatus] = useState<GateStatus>(apiMode === 'server' ? 'checking' : 'healthy');
  const [error, setError] = useState('');
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (apiMode !== 'server') return;
    let active = true;
    setStatus('checking');
    setError('');
    void checkServerHealth(apiBaseUrl).then((result) => {
      if (!active) return;
      setHealth(result.health);
      if (result.ok) {
        setStatus('healthy');
      } else {
        setStatus('blocked');
        setError(result.error);
      }
    });
    return () => { active = false; };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  if (apiMode !== 'server') return <>{children}</>;
  if (status === 'healthy') return <>{children}</>;

  if (status === 'checking') {
    return (
      <div className="state-page">
        <OperationProgress title="正在连接真实服务" detail="正在检查后端与数据库状态…" />
      </div>
    );
  }

  return (
    <div className="state-page">
      <span className="state-icon error">!</span>
      <h2>无法连接平台服务</h2>
      <p>当前为真实服务模式，页面不会退回演示数据。请确认后端已启动、数据库可访问后重试。</p>
      <p className="muted">服务地址：{apiBaseUrl}</p>
      {health && <p className="muted">服务状态：{health.status} · 数据库：{health.database}</p>}
      {error && <div className="empty error" role="alert">{error}</div>}
      <button className="btn primary" type="button" onClick={retry} data-testid="server.retry">重新连接</button>
    </div>
  );
}
