import type { AsyncTaskStatus, WorkflowStep } from '@longdao/contracts';
import type { AnalysisFields, CampaignSummary, FissionAsset, FissionState, WorkflowState } from '../features/workspace/types';

export const WORKFLOW_STORAGE_KEY = 'longdao.workflow.v1';

const workflowSteps: readonly WorkflowStep[] = ['product', 'video', 'fission', 'adflow', 'analysis'];
const taskStatuses: readonly AsyncTaskStatus[] = ['idle', 'running', 'succeeded', 'failed'];

const defaultAnalysis: AnalysisFields = { hook: '', audience: '', direction: '', reason: '' };

export const createDefaultWorkflowState = (): WorkflowState => ({
  version: 1,
  currentStep: 'product',
  selectedProductIds: [],
  selectedVideoIds: [],
  fission: {
    activeProductId: '',
    activeVideoId: '',
    frameIndex: 0,
    storyboardStatus: 'idle',
    generatedVideoStatus: 'idle',
    generatedVideoVersion: 0,
    count: 5,
    advancedOpen: false,
    analysisByFrame: {},
    results: [],
    approved: false,
  },
  campaigns: { campaigns: [], activeId: null },
  analyticsProductId: '',
  filters: {},
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const stringValue = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback;
const numberValue = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const booleanValue = (value: unknown, fallback: boolean): boolean => typeof value === 'boolean' ? value : fallback;
const enumValue = <T extends string>(value: unknown, values: readonly T[], fallback: T): T =>
  typeof value === 'string' && values.includes(value as T) ? value as T : fallback;

const sanitizeAnalysis = (input: unknown): AnalysisFields => {
  if (!isRecord(input)) return { ...defaultAnalysis };
  return {
    hook: stringValue(input.hook),
    audience: stringValue(input.audience),
    direction: stringValue(input.direction),
    reason: stringValue(input.reason),
  };
};

const sanitizeFissionAsset = (input: unknown): FissionAsset | null => {
  if (!isRecord(input) || typeof input.id !== 'string' || typeof input.productId !== 'string' || typeof input.videoId !== 'string' || typeof input.title !== 'string') return null;
  return { id: input.id, productId: input.productId, videoId: input.videoId, version: numberValue(input.version, 1), title: input.title };
};

const persistentStatus = (value: unknown): AsyncTaskStatus => {
  const status = enumValue(value, taskStatuses, 'idle');
  return status === 'running' ? 'idle' : status;
};

const sanitizeFission = (input: unknown, fallback: FissionState): FissionState => {
  if (!isRecord(input)) return fallback;
  const analysisByFrame = isRecord(input.analysisByFrame)
    ? Object.fromEntries(Object.entries(input.analysisByFrame).filter(([key]) => key.length > 0).map(([key, value]) => [key, sanitizeAnalysis(value)]))
    : {};
  const results = Array.isArray(input.results)
    ? input.results.map(sanitizeFissionAsset).filter((asset): asset is FissionAsset => asset !== null)
    : [];
  return {
    activeProductId: stringValue(input.activeProductId),
    activeVideoId: stringValue(input.activeVideoId),
    frameIndex: Math.max(0, Math.floor(numberValue(input.frameIndex, 0))),
    storyboardStatus: persistentStatus(input.storyboardStatus),
    generatedVideoStatus: persistentStatus(input.generatedVideoStatus),
    generatedVideoVersion: Math.max(0, Math.floor(numberValue(input.generatedVideoVersion, 0))),
    count: Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(numberValue(input.count, fallback.count)))),
    advancedOpen: booleanValue(input.advancedOpen, false),
    analysisByFrame,
    results,
    approved: booleanValue(input.approved, false),
  };
};

const sanitizeCampaign = (input: unknown): CampaignSummary | null => {
  if (!isRecord(input) || typeof input.id !== 'string' || typeof input.productId !== 'string' || typeof input.videoId !== 'string' || typeof input.status !== 'string' || typeof input.budget !== 'number' || !Number.isFinite(input.budget)) return null;
  return { id: input.id, productId: input.productId, videoId: input.videoId, status: input.status, budget: input.budget };
};

export function sanitizeWorkflowState(input: unknown): WorkflowState | null {
  if (!isRecord(input) || input.version !== 1) return null;
  const defaults = createDefaultWorkflowState();
  const campaignInput = isRecord(input.campaigns) ? input.campaigns : {};
  const campaigns = Array.isArray(campaignInput.campaigns)
    ? campaignInput.campaigns.map(sanitizeCampaign).filter((campaign): campaign is CampaignSummary => campaign !== null)
    : [];
  const filters = isRecord(input.filters)
    ? Object.fromEntries(Object.entries(input.filters).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {};
  const activeId = typeof campaignInput.activeId === 'string' && campaigns.some((campaign) => campaign.id === campaignInput.activeId)
    ? campaignInput.activeId
    : null;

  return {
    version: 1,
    currentStep: enumValue(input.currentStep, workflowSteps, defaults.currentStep),
    selectedProductIds: strings(input.selectedProductIds),
    selectedVideoIds: strings(input.selectedVideoIds),
    fission: sanitizeFission(input.fission, defaults.fission),
    campaigns: { campaigns, activeId },
    analyticsProductId: stringValue(input.analyticsProductId),
    filters,
  };
}

function removePersistedState(): void {
  try {
    window.localStorage.removeItem(WORKFLOW_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
  }
}

export function loadWorkflowState(): WorkflowState | null {
  try {
    const raw = window.localStorage.getItem(WORKFLOW_STORAGE_KEY);
    if (!raw) return null;
    const state = sanitizeWorkflowState(JSON.parse(raw));
    if (state) return state;
  } catch {
    // Treat parsing and storage access errors as an empty local workflow.
  }
  removePersistedState();
  return null;
}

export function saveWorkflowState(state: WorkflowState): void {
  try {
    const sanitized = sanitizeWorkflowState(state);
    if (!sanitized) {
      removePersistedState();
      return;
    }
    window.localStorage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Persistence is best-effort and must not make the application unusable.
  }
}
