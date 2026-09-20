export type ApiMode = 'mock' | 'server';

export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:4000';

/**
 * 数据模式解析规则：只有显式设置 'mock' 才使用内置模拟数据，
 * 缺少配置、拼写错误或设置为 'server' 都落到真实服务端。
 */
export function resolveApiMode(value: unknown): ApiMode {
  return typeof value === 'string' && value.trim().toLowerCase() === 'mock' ? 'mock' : 'server';
}

export function resolveApiBaseUrl(value: unknown): string {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/, '');
}

/**
 * 前端数据模式与后端地址的唯一来源。
 *
 * 默认使用真实 Fastify 服务端；只有显式设置 VITE_API_MODE=mock
 * 才回退到内置模拟数据，避免配置错误被静默伪装成可用状态。
 * 测试环境由 vite.config.ts 的 test.env 显式指定 mock。
 */
export const apiMode: ApiMode = resolveApiMode(import.meta.env.VITE_API_MODE);
export const apiBaseUrl = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
export const isMockMode = apiMode === 'mock';

/** 返回用户可读的数据来源说明，用于界面提示当前是否在演示数据模式。 */
export const apiModeLabel = apiMode === 'server' ? '真实服务' : '演示数据';

export function assertServerConfig(): string | null {
  if (apiMode !== 'server') return null;
  try {
    const url = new URL(apiBaseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return `VITE_API_BASE_URL 必须使用 http/https：${apiBaseUrl}`;
    }
  } catch {
    return `VITE_API_BASE_URL 配置无效：${apiBaseUrl}`;
  }
  return null;
}
