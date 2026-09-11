import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { apiMode } from '../../services/api-client';
import { serverAuth, type SessionState } from '../../services/server-api';

export type AuthStatus = 'idle' | 'checking' | 'authenticated' | 'anonymous';

export interface AuthSessionValue {
  mode: 'mock' | 'server';
  status: AuthStatus;
  session: SessionState | null;
  error: string;
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
}

const AuthSessionContext = createContext<AuthSessionValue | null>(null);

export function AuthSessionProvider({ children }: PropsWithChildren) {
  const [status, setStatus] = useState<AuthStatus>(apiMode === 'server' ? 'checking' : 'authenticated');
  const [session, setSession] = useState<SessionState | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (apiMode !== 'server') return;
    let active = true;
    serverAuth.me()
      .then((me) => { if (!active) return; setSession(me); setStatus(me ? 'authenticated' : 'anonymous'); })
      .catch(() => { if (active) { setSession(null); setStatus('anonymous'); } });
    return () => { active = false; };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    setError('');
    try {
      const next = await serverAuth.login(email, password);
      setSession(next);
      setStatus('authenticated');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败，请检查账号或密码。');
      throw cause;
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await serverAuth.logout();
    } finally {
      setSession(null);
      setStatus('anonymous');
    }
  }, []);

  const value = useMemo<AuthSessionValue>(() => ({ mode: apiMode, status, session, error, login, logout }), [status, session, error, login, logout]);
  return <AuthSessionContext.Provider value={value}>{children}</AuthSessionContext.Provider>;
}

export function useAuthSession(): AuthSessionValue {
  const value = useContext(AuthSessionContext);
  if (!value) throw new Error('useAuthSession must be used within an AuthSessionProvider');
  return value;
}
