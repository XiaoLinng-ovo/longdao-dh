import { apiBaseUrl } from './api-config';
import type { AppRole } from '@longdao/contracts';

export interface SessionState {
  id: string;
  email: string;
  displayName: string;
  workspaceId: string | null;
  role: AppRole | null;
}

export interface ServerAuth {
  login(email: string, password: string): Promise<SessionState>;
  register(input: { email: string; password: string; displayName?: string; workspaceName?: string }): Promise<SessionState>;
  logout(): Promise<void>;
  me(): Promise<SessionState | null>;
}

type AuthUserPayload = { id: string; email: string; displayName: string; workspaceId?: string | null; role?: string | null };

function toAppRole(input: unknown): AppRole | null {
  return input === 'brand_operator' || input === 'creator' || input === 'agency_operator' || input === 'platform_admin'
    ? input
    : null;
}

export function createServerAuth({ baseUrl, fetchImpl = fetch }: { baseUrl: string; fetchImpl?: typeof fetch }): ServerAuth {
  const root = baseUrl.replace(/\/$/, '');
  let csrfToken: string | null = null;
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const requestInit: RequestInit = { credentials: 'include', ...init };
    const method = (init?.method ?? 'GET').toUpperCase();
    if (csrfToken && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headers = new Headers(init?.headers);
      if (!headers.has('x-csrf-token')) headers.set('x-csrf-token', csrfToken);
      requestInit.headers = headers;
    }
    const response = await fetchImpl(`${root}${path}`, requestInit);
    const responseCsrfToken = response.headers?.get?.('x-csrf-token');
    if (responseCsrfToken) csrfToken = responseCsrfToken;
    let body: { data?: T; error?: { message?: string } | null };
    try {
      body = await response.json() as typeof body;
    } catch {
      throw new Error(`API returned invalid JSON (${response.status})`);
    }
    if (!response.ok || body.error) throw new Error(body.error?.message ?? `API request failed (${response.status})`);
    return body.data as T;
  };
  const map = (data: AuthUserPayload): SessionState => ({
    id: data.id,
    email: data.email,
    displayName: data.displayName,
    workspaceId: data.workspaceId ?? null,
    role: toAppRole(data.role),
  });
  return {
    async login(email, password) {
      const data = await request<{ user: AuthUserPayload; workspaceId: string | null }>('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      // 登录接口已经返回当前用户，直接使用响应中的 user，避免浏览器 cookie 尚未及时写入时被 /me 的 401 阻断登录流程。
      return map({ ...data.user, workspaceId: data.workspaceId ?? data.user.workspaceId ?? null });
    },
    async register(input) {
      const data = await request<{ user: AuthUserPayload; workspaceId: string | null }>('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return map({ ...data.user, workspaceId: data.workspaceId ?? data.user.workspaceId ?? null });
    },
    async logout() {
      await request<{ loggedOut: boolean }>('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      csrfToken = null;
    },
    async me() {
      try {
        const data = await request<AuthUserPayload>('/api/auth/me');
        return map(data);
      } catch {
        return null;
      }
    },
  };
}

export const serverAuth = createServerAuth({
  baseUrl: apiBaseUrl,
});

