import { apiBaseUrl } from './api-config';
import type { AppRole } from '@longdao/contracts';

export interface SessionState {
  id: string;
  email: string;
  displayName: string;
  workspaceId: string | null;
  organizationName?: string | null;
  role: AppRole | null;
}

export interface RegistrationEmailCodeResult {
  sent: boolean;
  expiresInSeconds: number;
  retryAfterSeconds: number;
}

export interface ServerAuth {
  login(email: string, password: string): Promise<SessionState>;
  sendRegistrationEmailCode(email: string, invitationCode?: string): Promise<RegistrationEmailCodeResult>;
  register(input: { email: string; password: string; verificationCode: string; invitationCode?: string; displayName?: string; workspaceName?: string }): Promise<SessionState>;
  logout(): Promise<void>;
  me(): Promise<SessionState | null>;
}

type AuthUserPayload = { id: string; email: string; displayName: string; workspaceId?: string | null; organizationName?: string | null; role?: string | null };

function toAppRole(input: unknown): AppRole | null {
  return input === 'brand_operator' || input === 'agency_operator' || input === 'tenant_admin' || input === 'platform_admin'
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
    let response: Response;
    try { response = await fetchImpl(`${root}${path}`, requestInit); }
    catch { throw new Error('网络连接失败，请检查网络后重试'); }
    const responseCsrfToken = response.headers?.get?.('x-csrf-token');
    if (responseCsrfToken) csrfToken = responseCsrfToken;
    let body: { data?: T; error?: { code?: string; message?: string } | null };
    try {
      body = await response.json() as typeof body;
    } catch {
      throw new Error('登录服务暂时不可用，请稍后重试');
    }
    if (!response.ok || body.error) {
      const messages: Record<string, string> = {
        INVALID_CREDENTIALS: '邮箱或密码错误，请重新输入', INVALID_LOGIN: '请输入邮箱和密码',
        INVALID_REQUEST: '请检查填写的信息是否完整、格式是否正确',
        WORKSPACE_ACCESS_DENIED: '当前账号没有工作空间访问权限，请联系管理员',
        UNAUTHENTICATED: '登录已失效，请重新登录',
      };
      const serverMessage = body.error?.message;
      throw new Error(messages[body.error?.code ?? ''] ?? (response.status === 429 ? '操作过于频繁，请稍后重试'
        : serverMessage && /[\u4e00-\u9fff]/.test(serverMessage) ? serverMessage : '登录服务暂时不可用，请稍后重试'));
    }
    return body.data as T;
  };
  const map = (data: AuthUserPayload): SessionState => ({
    id: data.id,
    email: data.email,
    displayName: data.displayName,
    workspaceId: data.workspaceId ?? null,
    role: toAppRole(data.role),
    ...(data.organizationName!==undefined?{organizationName:data.organizationName}:{}),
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
    async sendRegistrationEmailCode(email, invitationCode) {
      return request<RegistrationEmailCodeResult>('/api/auth/register/email-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, invitationCode: invitationCode?.trim() || undefined }),
      });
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

