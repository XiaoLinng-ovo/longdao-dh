import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { apiMode } from '../../services/api-config';
import { serverAuth, type RegistrationEmailCodeResult, type ServerAuth, type SessionState } from '../../services/server-auth';

export type AuthStatus = 'idle' | 'checking' | 'authenticated' | 'anonymous';

export interface AuthSessionValue {
  mode: 'mock' | 'server';
  status: AuthStatus;
  session: SessionState | null;
  error: string;
  clearError(): void;
  login(email: string, password: string): Promise<void>;
  sendRegistrationEmailCode(email: string, invitationCode?: string): Promise<RegistrationEmailCodeResult>;
  register(input: { email: string; password: string; verificationCode: string; invitationCode?: string; displayName?: string; workspaceName?: string }): Promise<void>;
  logout(): Promise<void>;
}

export interface AuthSessionProviderProps extends PropsWithChildren {
  /** Test seam for server-mode auth switching; defaults to the env-driven serverAuth client. */
  auth?: ServerAuth;
}

const AuthSessionContext = createContext<AuthSessionValue | null>(null);

export function AuthSessionProvider({ children, auth = serverAuth }: AuthSessionProviderProps) {
  const [status, setStatus] = useState<AuthStatus>(apiMode === 'server' ? 'checking' : 'authenticated');
  const [session, setSession] = useState<SessionState | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (apiMode !== 'server') return;
    let active = true;
    auth.me()
      .then((me) => { if (!active) return; setSession(me); setStatus(me ? 'authenticated' : 'anonymous'); })
      .catch(() => { if (active) { setSession(null); setStatus('anonymous'); } });
    return () => { active = false; };
  }, [auth]);

  const clearError = useCallback(() => setError(''), []);

  const login = useCallback(async (email: string, password: string) => {
    setError('');
    try {
      const next = await auth.login(email, password);
      setSession(next);
      setStatus('authenticated');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败，请检查账号或密码。');
      throw cause;
    }
  }, [auth]);

  const sendRegistrationEmailCode = useCallback(async (email: string, invitationCode?: string) => {
    setError('');
    try {
      return await auth.sendRegistrationEmailCode(email, invitationCode);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '验证码发送失败，请稍后重试。');
      throw cause;
    }
  }, [auth]);

  const register = useCallback(async (input: { email: string; password: string; verificationCode: string; invitationCode?: string; displayName?: string; workspaceName?: string }) => {
    setError('');
    try {
      const next = await auth.register(input);
      setSession(next);
      setStatus('authenticated');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '注册失败，请稍后重试。');
      throw cause;
    }
  }, [auth]);

  const logout = useCallback(async () => {
    try {
      await auth.logout();
    } finally {
      setSession(null);
      setStatus('anonymous');
    }
  }, [auth]);

  const value = useMemo<AuthSessionValue>(() => ({
    mode: apiMode,
    status,
    session,
    error,
    clearError,
    login,
    sendRegistrationEmailCode,
    register,
    logout,
  }), [status, session, error, clearError, login, sendRegistrationEmailCode, register, logout]);
  return <AuthSessionContext.Provider value={value}>{children}</AuthSessionContext.Provider>;
}

export function useAuthSession(): AuthSessionValue {
  const value = useContext(AuthSessionContext);
  if (!value) throw new Error('useAuthSession must be used within an AuthSessionProvider');
  return value;
}

export function useOptionalAuthSession(): AuthSessionValue | null {
  return useContext(AuthSessionContext);
}
