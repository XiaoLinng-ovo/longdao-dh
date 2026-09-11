import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type PropsWithChildren } from 'react';

/** @deprecated Production routes use PlatformStateProvider. Kept for legacy feature tests and migration compatibility. */
import type { WorkflowStep } from '@longdao/contracts';
import type { CampaignSummary, FissionState, WorkflowState } from '../features/workspace/types';
import { createDefaultWorkflowState, loadWorkflowState, saveWorkflowState } from '../services/storage';

export type WorkflowAction =
  | { type: 'setStep'; step: WorkflowStep }
  | { type: 'setFilters'; filters: Record<string, string> }
  | { type: 'toggleProduct'; productId: string }
  | { type: 'toggleVideo'; videoId: string }
  | { type: 'setFission'; fission: Partial<FissionState> }
  | { type: 'upsertCampaign'; campaign: CampaignSummary }
  | { type: 'setAnalyticsProduct'; productId: string }
  | { type: 'resetWorkflow' };

const toggleId = (ids: string[], id: string): string[] => ids.includes(id) ? ids.filter((current) => current !== id) : [...ids, id];

export function workflowReducer(state: WorkflowState, action: WorkflowAction): WorkflowState {
  switch (action.type) {
    case 'setStep': return { ...state, currentStep: action.step };
    case 'setFilters': return { ...state, filters: { ...state.filters, ...action.filters } };
    case 'toggleProduct': return { ...state, selectedProductIds: toggleId(state.selectedProductIds, action.productId) };
    case 'toggleVideo': return { ...state, selectedVideoIds: toggleId(state.selectedVideoIds, action.videoId) };
    case 'setFission': return { ...state, fission: { ...state.fission, ...action.fission } };
    case 'upsertCampaign': {
      const existing = state.campaigns.campaigns.findIndex((campaign) => campaign.id === action.campaign.id);
      const campaigns = existing === -1
        ? [...state.campaigns.campaigns, action.campaign]
        : state.campaigns.campaigns.map((campaign, index) => index === existing ? action.campaign : campaign);
      return { ...state, campaigns: { campaigns, activeId: action.campaign.id } };
    }
    case 'setAnalyticsProduct': return { ...state, analyticsProductId: action.productId };
    case 'resetWorkflow': return createDefaultWorkflowState();
  }
}

export interface WorkflowStore {
  state: WorkflowState;
  setStep(step: WorkflowStep): void;
  setFilters(filters: Record<string, string>): void;
  toggleProduct(productId: string): void;
  toggleVideo(videoId: string): void;
  setFission(fission: Partial<FissionState>): void;
  upsertCampaign(campaign: CampaignSummary): void;
  setAnalyticsProduct(productId: string): void;
  resetWorkflow(): void;
}

const WorkflowStoreContext = createContext<WorkflowStore | null>(null);

function toStore(state: WorkflowState, dispatch: Dispatch<WorkflowAction>): WorkflowStore {
  return {
    state,
    setStep: (step) => dispatch({ type: 'setStep', step }),
    setFilters: (filters) => dispatch({ type: 'setFilters', filters }),
    toggleProduct: (productId) => dispatch({ type: 'toggleProduct', productId }),
    toggleVideo: (videoId) => dispatch({ type: 'toggleVideo', videoId }),
    setFission: (fission) => dispatch({ type: 'setFission', fission }),
    upsertCampaign: (campaign) => dispatch({ type: 'upsertCampaign', campaign }),
    setAnalyticsProduct: (productId) => dispatch({ type: 'setAnalyticsProduct', productId }),
    resetWorkflow: () => dispatch({ type: 'resetWorkflow' }),
  };
}

export function WorkflowProvider({ children, initialState }: PropsWithChildren<{ initialState?: WorkflowState }>) {
  const [state, dispatch] = useReducer(workflowReducer, initialState, (provided) => provided ?? loadWorkflowState() ?? createDefaultWorkflowState());
  useEffect(() => { saveWorkflowState(state); }, [state]);
  const store = useMemo(() => toStore(state, dispatch), [state]);
  return <WorkflowStoreContext.Provider value={store}>{children}</WorkflowStoreContext.Provider>;
}

export function useWorkflowStore(): WorkflowStore {
  const store = useContext(WorkflowStoreContext);
  if (!store) throw new Error('useWorkflowStore must be used within a WorkflowProvider');
  return store;
}
