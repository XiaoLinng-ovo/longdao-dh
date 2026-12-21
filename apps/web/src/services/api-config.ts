export type ApiMode = 'mock' | 'server';

export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:4000';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const isQuickTunnelHost = (hostname: string) => hostname.endsWith('.trycloudflare.com');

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
 * Keep local development authentication cookies on the same site as the page.
 *
 * `localhost` and `127.0.0.1` are different cookie sites. When the page is
 * opened with one name and the API is configured with the other, browsers do
 * not send the SameSite=Lax session cookie on the API fetches. This makes a
 * successful login look authenticated in React while every subsequent API
 * request returns 401. Only rewrite between loopback hostnames; production
 * and non-local API URLs are left untouched.
 */
export function resolveRuntimeApiBaseUrl(
  value: unknown,
  pageHref?: string,
  useDevProxy = false,
): string {
  if (value === 'same-origin') {
    return pageHref ? new URL(pageHref).origin : DEFAULT_API_BASE_URL;
  }
  const baseUrl = resolveApiBaseUrl(value);
  if (!pageHref) return baseUrl;

  try {
    const apiUrl = new URL(baseUrl);
    const pageUrl = new URL(pageHref);
    if (
      useDevProxy &&
      isQuickTunnelHost(apiUrl.hostname) &&
      (LOOPBACK_HOSTS.has(pageUrl.hostname) || isQuickTunnelHost(pageUrl.hostname))
    ) {
      return pageUrl.origin;
    }
    if (
      LOOPBACK_HOSTS.has(apiUrl.hostname) &&
      LOOPBACK_HOSTS.has(pageUrl.hostname) &&
      apiUrl.hostname !== pageUrl.hostname
    ) {
      apiUrl.hostname = pageUrl.hostname;
      return apiUrl.toString().replace(/\/+$/, '');
    }
  } catch {
    // `assertServerConfig` reports malformed values separately. Preserve the
    // original string here so configuration errors remain visible to the UI.
  }

  return baseUrl;
}

/**
 * 前端数据模式与后端地址的唯一来源。
 *
 * 默认使用真实 Fastify 服务端；只有显式设置 VITE_API_MODE=mock
 * 才回退到内置模拟数据，避免配置错误被静默伪装成可用状态。
 * 测试环境由 vite.config.ts 的 test.env 显式指定 mock。
 */
export const apiMode: ApiMode = resolveApiMode(import.meta.env.VITE_API_MODE);
export const apiBaseUrl = resolveRuntimeApiBaseUrl(
  import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.PROD ? 'same-origin' : undefined),
  typeof window === 'undefined' ? undefined : window.location.href,
  import.meta.env.DEV,
);
export const isMockMode = apiMode === 'mock';

/**
 * Optional provider override for product selection. When omitted, the server
 * resolves the provider from the authenticated workspace settings. Keeping
 * this opt-in avoids silently replacing an unavailable real provider in
 * deployed environments.
 */
export const productSelectionSourceOverride = (() => {
  const source = import.meta.env.VITE_PRODUCT_SELECTION_SOURCE;
  return source === 'mock' || source === 'juliang_baiying' || source === 'doubao_search'
    ? source
    : undefined;
})();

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
