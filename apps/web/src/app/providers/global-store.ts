import { create } from 'zustand';
import type { Role } from '../../features/auth/roles';

export interface GlobalWorkspace {
  id: string;
  name: string;
}

export interface UiPreferences {
  compact: boolean;
  theme: 'light' | 'dark' | 'system';
}

export type WorkflowLockState = 'idle' | 'locked' | 'processing';

export interface GlobalStore {
  currentWorkspace: GlobalWorkspace | null;
  role: Role | null;
  uiPreferences: UiPreferences;
  workflowLock: WorkflowLockState;
  workspaceDataRefreshing: boolean;
  setCurrentWorkspace(workspace: GlobalWorkspace | null): void;
  setRole(role: Role | null): void;
  updateUiPreferences(preferences: Partial<UiPreferences>): void;
  setWorkflowLock(lock: WorkflowLockState): void;
  setWorkspaceDataRefreshing(refreshing: boolean): void;
}

const initialUiPreferences: UiPreferences = {
  compact: false,
  theme: 'system',
};

export const useGlobalStore = create<GlobalStore>((set) => ({
  currentWorkspace: null,
  role: null,
  uiPreferences: initialUiPreferences,
  workflowLock: 'idle',
  workspaceDataRefreshing: false,
  setCurrentWorkspace: (currentWorkspace) => set({ currentWorkspace }),
  setRole: (role) => set({ role }),
  updateUiPreferences: (preferences) => set((state) => ({
    uiPreferences: { ...state.uiPreferences, ...preferences },
  })),
  setWorkflowLock: (workflowLock) => set({ workflowLock }),
  setWorkspaceDataRefreshing: (workspaceDataRefreshing) => set({ workspaceDataRefreshing }),
}));