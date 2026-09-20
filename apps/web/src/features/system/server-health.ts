export interface ServerHealth {
  status: string;
  service: string;
  database: 'connected' | 'not_configured' | 'unavailable';
}

export interface ServerHealthCheck {
  ok: boolean;
  health: ServerHealth | null;
  error: string;
}

interface Envelope<T> {
  data?: T;
  error?: { code?: string; message?: string } | null;
}

/**
 * 启动前探活：server 模式下必须确认 Fastify 服务可达，
 * 否则页面直接进入阻断态，不能静默退回 mock 数据。
 */
export async function checkServerHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ServerHealthCheck> {
  const root = baseUrl.replace(/\/$/, '');
  try {
    const response = await fetchImpl(`${root}/api/health`, { credentials: 'include' });
    const text = await response.text();
    let payload: Envelope<ServerHealth> | null = null;
    if (text) {
      try {
        payload = JSON.parse(text) as Envelope<ServerHealth>;
      } catch {
        return { ok: false, health: null, error: `服务健康检查返回了非 JSON 响应（HTTP ${response.status}）` };
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        health: payload?.data ?? null,
        error: payload?.error?.message || `服务健康检查失败（HTTP ${response.status}）`,
      };
    }
    if (!payload?.data) return { ok: false, health: null, error: '服务健康检查缺少 data 字段' };
    return {
      ok: payload.data.database !== 'unavailable',
      health: payload.data,
      error: payload.data.database === 'unavailable' ? '数据库不可用' : '',
    };
  } catch (cause) {
    return { ok: false, health: null, error: cause instanceof Error ? cause.message : '无法连接后端服务' };
  }
}
