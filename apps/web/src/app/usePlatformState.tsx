import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import type { PersistedWorkflow } from './types';
import { defaultPersistedWorkflow, loadPersistedWorkflow, savePersistedWorkflow, WORKFLOW_STORAGE_KEY } from './types';

export type ActionProgressState = { title: string; detail?: string; progress: number } | null;

export interface PlatformStateStore {
  state: PersistedWorkflow;
  patch(next: Partial<PersistedWorkflow> | ((current: PersistedWorkflow) => Partial<PersistedWorkflow>)): void;
  notify(message: string): void;
  toast: string;
  reset(): void;
  actionProgress: ActionProgressState;
  startAction(title: string, detail?: string): void;
  updateAction(progress: number, detail?: string): void;
  finishAction(): void;
}

const PlatformStateContext = createContext<PlatformStateStore | null>(null);
const freshDefaultState = (): PersistedWorkflow => ({ ...defaultPersistedWorkflow, selectedProductIds: [], selectedVideoIds: [], campaigns: [], fission: { ...defaultPersistedWorkflow.fission, analysisByFrame: {}, results: [] }, filters: {} });

export function PlatformStateProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<PersistedWorkflow>(loadPersistedWorkflow);
  const [toast, setToast] = useState('');
  const [actionProgress, setActionProgress] = useState<ActionProgressState>(null);
  useEffect(() => savePersistedWorkflow(state), [state]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!actionProgress) return;
    const timer = window.setInterval(() => {
      if (typeof window === 'undefined') return;
      setActionProgress((current) => current && current.progress < 92 ? { ...current, progress: Math.min(92, current.progress + 3) } : current);
    }, 650);
    return () => window.clearInterval(timer);
  }, [Boolean(actionProgress)]);
  const patch = useCallback<PlatformStateStore['patch']>((next) => setState((current) => ({ ...current, ...(typeof next === 'function' ? next(current) : next) })), []);
  const notify = useCallback((message: string) => setToast(message), []);
  const startAction = useCallback((title: string, detail?: string) => setActionProgress({ title, detail, progress: 10 }), []);
  const updateAction = useCallback((progress: number, detail?: string) => setActionProgress((current) => current ? { ...current, progress: Math.max(0, Math.min(100, progress)), ...(detail === undefined ? {} : { detail }) } : current), []);
  const finishAction = useCallback(() => {
    setActionProgress((current) => current ? { ...current, progress: 100, detail: '已完成，正在打开结果…' } : current);
    if (typeof window !== 'undefined') window.setTimeout(() => setActionProgress(null), 360);
  }, []);
  const reset = useCallback(() => {
    setState(freshDefaultState());
    setActionProgress(null);
    try {
      window.localStorage.removeItem(WORKFLOW_STORAGE_KEY);
    } catch {
      // 本地存储不可用时仍然重置内存中的账号业务状态。
    }
  }, []);
  const value = useMemo<PlatformStateStore>(() => ({ state, patch, notify, toast, reset, actionProgress, startAction, updateAction, finishAction }), [state, patch, notify, toast, reset, actionProgress, startAction, updateAction, finishAction]);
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
