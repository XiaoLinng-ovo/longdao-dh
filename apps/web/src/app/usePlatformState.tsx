import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import type { PersistedWorkflow } from './types';
import { defaultPersistedWorkflow, loadPersistedWorkflow, savePersistedWorkflow, WORKFLOW_STORAGE_KEY } from './types';

export interface PlatformStateStore {
  state: PersistedWorkflow;
  patch(next: Partial<PersistedWorkflow>): void;
  notify(message: string): void;
  toast: string;
  reset(): void;
}

const PlatformStateContext = createContext<PlatformStateStore | null>(null);
const freshDefaultState = (): PersistedWorkflow => ({ ...defaultPersistedWorkflow, selectedProductIds: [], selectedVideoIds: [], campaigns: [], fission: { ...defaultPersistedWorkflow.fission, analysisByFrame: {}, results: [] }, filters: {} });

export function PlatformStateProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<PersistedWorkflow>(loadPersistedWorkflow);
  const [toast, setToast] = useState('');
  useEffect(() => savePersistedWorkflow(state), [state]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const patch = useCallback((next: Partial<PersistedWorkflow>) => setState((current) => ({ ...current, ...next })), []);
  const notify = useCallback((message: string) => setToast(message), []);
  const reset = useCallback(() => {
    setState(freshDefaultState());
    try {
      window.localStorage.removeItem(WORKFLOW_STORAGE_KEY);
    } catch {
      // 本地存储不可用时仍然重置内存中的账号业务状态。
    }
  }, []);
  const value = useMemo<PlatformStateStore>(() => ({ state, patch, notify, toast, reset }), [state, patch, notify, toast, reset]);
  return <PlatformStateContext.Provider value={value}>{children}</PlatformStateContext.Provider>;
}

export function usePlatformState(): PlatformStateStore {
  const value = useContext(PlatformStateContext);
  if (!value) throw new Error('usePlatformState must be used within a PlatformStateProvider');
  return value;
}
