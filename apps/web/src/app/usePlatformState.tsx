import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import type { PersistedWorkflow } from './types';
import { defaultPersistedWorkflow, loadPersistedWorkflow, savePersistedWorkflow, workflowStorageKey,WORKFLOW_STORAGE_KEY } from './types';
import { useOptionalAuthSession } from '../features/auth/auth-session';
import { useGlobalStore } from './providers/global-store';

export type ActionProgressState = { title: string; detail?: string; progress: number | null } | null;
export type NotificationOptions = { duration?: number; tone?: 'status' | 'error'; dedupeKey?: string };
type Notification = { message: string; duration: number; tone: 'status' | 'error'; dedupeKey?: string; overflow?: number };

export interface PlatformStateStore {
  state: PersistedWorkflow;
  patch(next: Partial<PersistedWorkflow> | ((current: PersistedWorkflow) => Partial<PersistedWorkflow>)): void;
  notify(message: string, options?: NotificationOptions): void;
  toast: string;
  toastTone: 'status' | 'error';
  reset(): void;
  actionProgress: ActionProgressState;
  startAction(title: string, detail?: string): void;
  updateAction(progress: number | null, detail?: string): void;
  finishAction(): void;
}

const PlatformStateContext = createContext<PlatformStateStore | null>(null);
const freshDefaultState = (): PersistedWorkflow => ({ ...defaultPersistedWorkflow, selectedProductIds: [], selectedVideoIds: [], campaigns: [], fission: { ...defaultPersistedWorkflow.fission, analysisByFrame: {}, results: [] }, filters: {} });

export function PlatformStateProvider({ children }: PropsWithChildren) {
  const auth=useOptionalAuthSession();
  const server=auth?.mode==='server';
  const scope=server?JSON.stringify([auth.status,auth.session?.id,auth.session?.workspaceId]):undefined;
  const persist=!server||auth.status==='authenticated';
  useEffect(()=>{
    if(server)try{localStorage.removeItem(WORKFLOW_STORAGE_KEY);}catch{/* Never import unowned legacy drafts in server mode. */}
  },[server,scope]);
  return <ScopedPlatformStateProvider key={scope??'mock'} scope={scope} persist={persist}>{children}</ScopedPlatformStateProvider>;
}

function ScopedPlatformStateProvider({children,scope,persist}:{children:React.ReactNode;scope?:string;persist:boolean}) {
  const [state, setState] = useState<PersistedWorkflow>(()=>persist?loadPersistedWorkflow(scope):freshDefaultState());
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const notification = notifications[0];
  const toast = notification?.message ?? '';
  const toastTone = notification?.tone ?? 'status';
  const auth = useOptionalAuthSession();
  const workspaceId = useGlobalStore(store => store.currentWorkspace?.id);
  const identity = JSON.stringify([auth?.status, auth?.session?.id, auth?.session?.workspaceId, workspaceId]);
  const [actionProgress, setActionProgress] = useState<ActionProgressState>(null);
  useEffect(() => {if(persist)savePersistedWorkflow(state,scope);}, [state,persist,scope]);
  useEffect(() => {
    if (!notification) return;
    const timer = window.setTimeout(() => setNotifications(current => current.slice(1)), notification.duration);
    return () => window.clearTimeout(timer);
  }, [notification]);
  useEffect(() => { setNotifications([]); }, [identity]);
  const patch = useCallback<PlatformStateStore['patch']>((next) => setState((current) => ({ ...current, ...(typeof next === 'function' ? next(current) : next) })), []);
  const notify = useCallback<PlatformStateStore['notify']>((message, options) => {
    if (!message) return;
    const requested = options?.duration ?? 3500;
    const next: Notification = { message, duration: Number.isFinite(requested) ? Math.max(1000, Math.min(4000, requested)) : 3500, tone: options?.tone ?? 'status', dedupeKey: options?.dedupeKey };
    setNotifications(current => {
      if (next.dedupeKey && current.some(item => item.dedupeKey === next.dedupeKey)) return current;
      if (next.tone !== 'error') return current[0]?.tone === 'error' ? current : [next];
      const errors = current.filter(item => item.tone === 'error');
      if (errors.length < 5) return [...errors, next];
      const count = (errors[4].overflow ?? 1) + 1;
      return [...errors.slice(0, 4), { ...errors[4], message: '另有 ' + count + ' 项操作失败，请查看对应页面', overflow: count }];
    });
  }, []);
  const startAction = useCallback((title: string, detail?: string) => setActionProgress({ title, detail, progress: null }), []);
  const updateAction = useCallback((progress: number | null, detail?: string) => setActionProgress((current) => current ? { ...current, progress: progress !== null && Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : null, ...(detail === undefined ? {} : { detail }) } : current), []);
  const finishAction = useCallback(() => {
    // Also called from finally/error paths: closing must not claim success.
    setActionProgress(null);
  }, []);
  const reset = useCallback(() => {
    setNotifications([]);
    setState(freshDefaultState());
    setActionProgress(null);
    try {
      window.localStorage.removeItem(workflowStorageKey(scope));
    } catch {
      // 本地存储不可用时仍然重置内存中的账号业务状态。
    }
  }, [scope]);
  const value = useMemo<PlatformStateStore>(() => ({ state, patch, notify, toast, toastTone, reset, actionProgress, startAction, updateAction, finishAction }), [state, patch, notify, toast, toastTone, reset, actionProgress, startAction, updateAction, finishAction]);
  return <PlatformStateContext.Provider value={value}>{children}</PlatformStateContext.Provider>;
}

export function useOptionalPlatformState(): PlatformStateStore | null {
  return useContext(PlatformStateContext);
}

export function usePlatformState(): PlatformStateStore {
  const value = useOptionalPlatformState();
  if (!value) throw new Error('usePlatformState must be used within a PlatformStateProvider');
  return value;
}
