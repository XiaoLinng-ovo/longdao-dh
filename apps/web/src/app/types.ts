import type { WorkflowStep } from '@longdao/contracts';
import { restoreProductSelectionDraft, restoreVideoMaterialsDraft, type ProductSelectionDraft, type VideoMaterialsDraft } from './workflow-drafts';

export type AnalysisDraft = { scene: string; person: string; product: string; mood: string; hook: string; audience: string; direction: string; reason: string };
export type RecreationStrategy = 'structure' | 'scene' | 'opening' | 'expression';
export type RecreationPolicy = { version: 1; variants: RecreationStrategy[] };
export type RecreationOptions = {
  version:1; durationSeconds:number; aspectRatio:'9:16'|'16:9'|'1:1'|'3:4'|'4:3'; resolution:'480p'|'720p'|'1080p';
  targetPlatform:'general'|'douyin'|'kuaishou'|'xiaohongshu'|'tiktok'|'youtube'; language:'zh-CN'|'en-US'|'ja-JP';
  voiceover:boolean; soundEffects:boolean; preserveBrand:boolean; brandAssetId?:string; transitionMode:'cut'|'tail-reference';
  timingMode?:'preserve-native'|'strict';
};
export type PersistedFission = {
  comprehensiveBrief?: { version:1; fingerprint:string; prompt:string; advisoryNotes:string[] } | null;
  comprehensivePromptRevision?:number;
  productSkuKey?:string;
  productBrief?: import('../services/fission-pipeline-api').ProductBrief;
  sourceVideoId?: string;
  sourceProductId?: string;
  analysisTaskId?: string;
  transcriptTaskId?: string;
  transcriptPending?: boolean;
  storyboardTaskId?: string;
  productVideoTaskId?: string;
  renderMode?: 'source-remix' | 'ai-original';
  batchTaskId?: string;
  storyboardOutput?: Record<string, unknown>;
  requiredFacts?: string[];
  recreationPolicy?: RecreationPolicy;
  recreationOptions?: RecreationOptions;
  frameIndex: number;
  analysisByFrame: Record<string, AnalysisDraft>;
  storyboard: boolean;
  storyboardVersion: number;
  generatedVideoReady: boolean;
  generatedVideoVersion: number;
  results: string[];
  advancedOpen: boolean;
};

export type CampaignStatus = '草稿' | '待审核' | '待投放' | '投放中' | '放量投放' | 'ROI异常' | '已暂停' | '已结束';

export type CampaignRecord = {
  id: string;
  name: string;
  video: string;
  budget: number;
  spend: number;
  views: number;
  conversion: number;
  roi: number;
  status: CampaignStatus;
  stopLoss: boolean;
  autoScale: boolean;
  productId?: string;
  videoId?: string;
  targetRoi?: number;
  rules?: import('../features/workspace/types').CampaignRules | null;
  startDate?: string;
  endDate?: string;
  ruleDecision?: import('../features/workspace/types').CampaignRuleDecision | null;
};

export type PersistedWorkflow = {
  version: 1;
  flowMode?: 'product' | 'recreation';
  recreationSessionId?: string;
  recreationSelectedVideoIds?: string[];
  recreationVideoMaterials?: VideoMaterialsDraft;
  recreationFission?: PersistedFission;
  selectedProductIds: string[];
  selectedVideoIds: string[];
  productSelection?: ProductSelectionDraft;
  videoMaterials?: VideoMaterialsDraft;
  currentStep: WorkflowStep;
  approved: boolean;
  count: number;
  campaigns: CampaignRecord[];
  fission: PersistedFission;
  filters: Record<string, string>;
};

export const WORKFLOW_STORAGE_KEY = 'longdao.workflow.v1';

export const defaultPersistedWorkflow: PersistedWorkflow = {
  version: 1,
  flowMode: 'product',
  selectedProductIds: [],
  selectedVideoIds: [],
  recreationSelectedVideoIds: [],
  currentStep: 'product',
  approved: false,
  count: 5,
  campaigns: [],
  fission: {
    frameIndex: 0,
    analysisByFrame: {},
    storyboard: false,
    storyboardVersion: 0,
    generatedVideoReady: false,
    generatedVideoVersion: 0,
    results: [],
    advancedOpen: false,
  },
  filters: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringArray = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const finiteInt = (value: unknown, fallback: number, min: number, max: number): number => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;

function migrateWorkflow(input: unknown): PersistedWorkflow | null {
  if (!isRecord(input) || !Array.isArray(input.selectedProductIds) || !Array.isArray(input.selectedVideoIds)) return null;
  const fissionInput = isRecord(input.fission) ? input.fission : {};
  const legacyCampaigns = isRecord(input.campaigns) && Array.isArray(input.campaigns.campaigns) ? input.campaigns.campaigns : input.campaigns;
  const campaigns = Array.isArray(legacyCampaigns) ? legacyCampaigns.filter(isRecord).map((item, index) => ({
    id: typeof item.id === 'string' ? item.id : `legacy-${index + 1}`,
    name: typeof item.name === 'string' ? item.name : '历史投流计划',
    video: typeof item.video === 'string' ? item.video : typeof item.videoId === 'string' ? item.videoId : '历史素材',
    budget: typeof item.budget === 'number' && Number.isFinite(item.budget) ? item.budget : 0,
    spend: typeof item.spend === 'number' && Number.isFinite(item.spend) ? item.spend : 0,
    views: typeof item.views === 'number' && Number.isFinite(item.views) ? item.views : 0,
    conversion: typeof item.conversion === 'number' && Number.isFinite(item.conversion) ? item.conversion : 0,
    roi: typeof item.roi === 'number' && Number.isFinite(item.roi) ? item.roi : 0,
    status: (['草稿', '待审核', '待投放', '投放中', '放量投放', 'ROI异常', '已暂停', '已结束'] as const).includes(item.status as any) ? item.status as CampaignStatus : '草稿',
    stopLoss: item.stopLoss === true,
    autoScale: item.autoScale === true,
    productId: typeof item.productId === 'string' ? item.productId : undefined,
    videoId: typeof item.videoId === 'string' ? item.videoId : undefined,
    targetRoi: typeof item.targetRoi === 'number' && Number.isFinite(item.targetRoi) ? item.targetRoi : undefined,
    startDate: typeof item.startDate === 'string' ? item.startDate : undefined,
    endDate: typeof item.endDate === 'string' ? item.endDate : undefined,
  } as CampaignRecord)) : [];
  const analysisByFrame = isRecord(fissionInput.analysisByFrame)
    ? Object.fromEntries(Object.entries(fissionInput.analysisByFrame).map(([key, value]) => [key, isRecord(value) ? {
      scene: typeof value.scene === 'string' ? value.scene : '居家生活', person: typeof value.person === 'string' ? value.person : '25-30岁女性',
      product: typeof value.product === 'string' ? value.product : '主推商品特写', mood: typeof value.mood === 'string' ? value.mood : '真实可信',
      hook: typeof value.hook === 'string' ? value.hook : '', audience: typeof value.audience === 'string' ? value.audience : '',
      direction: typeof value.direction === 'string' ? value.direction : '', reason: typeof value.reason === 'string' ? value.reason : '',
    } : { scene: '居家生活', person: '25-30岁女性', product: '主推商品特写', mood: '真实可信', hook: '', audience: '', direction: '', reason: '' }]))
    : {};
  return {
    ...defaultPersistedWorkflow,
    version: 1,
    flowMode: input.flowMode === 'recreation' ? 'recreation' : 'product',
    recreationSessionId: typeof input.recreationSessionId === 'string' ? input.recreationSessionId : undefined,
    selectedProductIds: stringArray(input.selectedProductIds),
    selectedVideoIds: stringArray(input.selectedVideoIds),
    recreationSelectedVideoIds: stringArray(input.recreationSelectedVideoIds),
    productSelection: restoreProductSelectionDraft(input.productSelection),
    videoMaterials: restoreVideoMaterialsDraft(input.videoMaterials),
    recreationVideoMaterials: restoreVideoMaterialsDraft(input.recreationVideoMaterials),
    recreationFission: isRecord(input.recreationFission) ? {
      ...defaultPersistedWorkflow.fission,
      ...input.recreationFission,
      analysisByFrame: isRecord(input.recreationFission.analysisByFrame) ? input.recreationFission.analysisByFrame as Record<string, AnalysisDraft> : {},
    } : undefined,
    currentStep: ['product', 'video', 'fission', 'adflow', 'analysis'].includes(String(input.currentStep)) ? input.currentStep as WorkflowStep : 'product',
    approved: typeof input.approved === 'boolean' ? input.approved : typeof fissionInput.approved === 'boolean' ? fissionInput.approved : false,
    count: finiteInt(input.count ?? fissionInput.count, 5, 1, Number.MAX_SAFE_INTEGER),
    campaigns,
    fission: {
      sourceVideoId: typeof fissionInput.sourceVideoId === 'string' ? fissionInput.sourceVideoId : undefined,
      sourceProductId: typeof fissionInput.sourceProductId === 'string' ? fissionInput.sourceProductId : undefined,
      analysisTaskId: typeof fissionInput.analysisTaskId === 'string' ? fissionInput.analysisTaskId : undefined,
      transcriptTaskId: typeof fissionInput.transcriptTaskId === 'string' ? fissionInput.transcriptTaskId : undefined,
      transcriptPending: typeof fissionInput.transcriptPending === 'boolean' ? fissionInput.transcriptPending : undefined,
      storyboardTaskId: typeof fissionInput.storyboardTaskId === 'string' ? fissionInput.storyboardTaskId : undefined,
      productVideoTaskId: typeof fissionInput.productVideoTaskId === 'string' ? fissionInput.productVideoTaskId : undefined,
      renderMode: fissionInput.renderMode === 'source-remix' || fissionInput.renderMode === 'ai-original' ? fissionInput.renderMode : undefined,
      batchTaskId: typeof fissionInput.batchTaskId === 'string' ? fissionInput.batchTaskId : undefined,
      storyboardOutput: isRecord(fissionInput.storyboardOutput) ? fissionInput.storyboardOutput : undefined,
      frameIndex: finiteInt(fissionInput.frameIndex, 0, 0, 3), analysisByFrame,
      storyboard: typeof fissionInput.storyboard === 'boolean' ? fissionInput.storyboard : fissionInput.storyboardStatus === 'succeeded',
      storyboardVersion: finiteInt(fissionInput.storyboardVersion, 0, 0, 999),
      generatedVideoReady: typeof fissionInput.generatedVideoReady === 'boolean' ? fissionInput.generatedVideoReady : fissionInput.generatedVideoStatus === 'succeeded',
      generatedVideoVersion: finiteInt(fissionInput.generatedVideoVersion, 0, 0, 999),
      results: Array.isArray(fissionInput.results) ? fissionInput.results.filter((item): item is string => typeof item === 'string') : [],
      advancedOpen: typeof fissionInput.advancedOpen === 'boolean' ? fissionInput.advancedOpen : false,
    },
    filters: isRecord(input.filters) ? Object.fromEntries(Object.entries(input.filters).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {},
  };
}

export function workflowStorageKey(scope?: string): string {
  return scope ? 'longdao.workflow.v2:' + encodeURIComponent(scope) : WORKFLOW_STORAGE_KEY;
}

export function loadPersistedWorkflow(scope?: string): PersistedWorkflow {
  const key=workflowStorageKey(scope);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return defaultPersistedWorkflow;
    const migrated = migrateWorkflow(JSON.parse(raw));
    if (!migrated) throw new Error('invalid workflow');
    return migrated;
  } catch {
    try { window.localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    return defaultPersistedWorkflow;
  }
}

export function savePersistedWorkflow(state: PersistedWorkflow, scope?: string): void {
  try {
    window.localStorage.setItem(workflowStorageKey(scope), JSON.stringify(migrateWorkflow(state) ?? defaultPersistedWorkflow));
  } catch {
    // Keep in-memory navigation usable when browser storage is unavailable.
  }
}
