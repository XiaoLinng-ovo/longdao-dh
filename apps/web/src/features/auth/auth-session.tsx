import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import {QueryClientContext} from '@tanstack/react-query';
import {setRequestIdentity} from '../../services/request-identity';
import {useGlobalStore} from '../../app/providers/global-store';
import { apiMode } from '../../services/api-config';
import { serverAuth, type RegistrationEmailCodeResult, type ServerAuth, type SessionState } from '../../services/server-auth';

export type AuthStatus = 'idle' | 'checking' | 'authenticated' | 'anonymous';

export interface AuthSessionValue {
  mode: 'mock' | 'server';
  status: AuthStatus;
  session: SessionState | null;
  error: string;
  clearError(): void;
  updateProfile?(profile: Pick<SessionState, 'displayName' | 'email'>): void;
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
export const SESSION_CHANGE_KEY='longdao.session-change.v1';
function publishSessionChange(){try{localStorage.setItem(SESSION_CHANGE_KEY,crypto.randomUUID());}catch{/* Focus revalidation also checks the server identity. */}}

export function AuthSessionProvider({ children, auth = serverAuth }: AuthSessionProviderProps) {
  const [status, setStatus] = useState<AuthStatus>(apiMode === 'server' ? 'checking' : 'authenticated');
  const [session, setSession] = useState<SessionState | null>(null);
  const [error, setError] = useState('');
  const sequence=useRef(0),queryClient=useContext(QueryClientContext);
  const identity=status==='authenticated'&&session?JSON.stringify([session.id,session.workspaceId]):null;
  const previousIdentity=useRef<string|null>(null);
  useLayoutEffect(()=>{
    if(apiMode!=='server')return;
    setRequestIdentity(identity&&session?{userId:session.id,workspaceId:session.workspaceId}:null);
    if(previousIdentity.current!==identity){
      queryClient?.clear();
      useGlobalStore.getState().setCurrentWorkspace(null);
      previousIdentity.current=identity;
    }
  },[identity,queryClient,session]);

  const refreshSession=useCallback(async(block=false)=>{
    if(apiMode!=='server')return;
    const attempt=++sequence.current;
    if(block){setRequestIdentity(null);setStatus('checking');}
    try{
      const me=await auth.me();
      if(attempt!==sequence.current)return;
      setSession(me);setStatus(me?'authenticated':'anonymous');
    }catch{if(attempt===sequence.current){setSession(null);setStatus('anonymous');}}
  },[auth]);

  useEffect(() => {
    if (apiMode !== 'server') return;
    void refreshSession();
    const storage=(event:StorageEvent)=>{if(event.key===SESSION_CHANGE_KEY)void refreshSession(true);};
    const focus=()=>{void refreshSession();};
    const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void refreshSession();},30000);
    window.addEventListener('storage',storage);window.addEventListener('focus',focus);
    return () => {clearInterval(timer);sequence.current++;window.removeEventListener('storage',storage);window.removeEventListener('focus',focus);};
  }, [refreshSession]);

  const clearError = useCallback(() => setError(''), []);
  const updateProfile = useCallback((profile: Pick<SessionState, 'displayName' | 'email'>) => {
    setSession(current => current ? { ...current, displayName: profile.displayName, email: profile.email } : current);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const attempt=++sequence.current;
    setError('');
    try {
      const next = await auth.login(email, password);
      if(attempt!==sequence.current)return;
      setSession(next);
      setStatus('authenticated');
      publishSessionChange();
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
    const attempt=++sequence.current;
    setError('');
    try {
      const next = await auth.register(input);
      if(attempt!==sequence.current)return;
      setSession(next);
      setStatus('authenticated');
      publishSessionChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '注册失败，请稍后重试。');
      throw cause;
    }
  }, [auth]);

  const logout = useCallback(async () => {
    ++sequence.current;
    try {
      await auth.logout();
    } finally {
      setSession(null);
      setStatus('anonymous');
      setRequestIdentity(null);publishSessionChange();
    }
  }, [auth]);

  const value = useMemo<AuthSessionValue>(() => ({
    mode: apiMode,
    status,
    session,
    error,
    clearError,
    updateProfile,
    login,
    sendRegistrationEmailCode,
    register,
    logout,
  }), [status, session, error, clearError, updateProfile, login, sendRegistrationEmailCode, register, logout]);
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
