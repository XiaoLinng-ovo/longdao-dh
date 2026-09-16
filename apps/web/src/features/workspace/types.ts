import type { AsyncTaskStatus, WorkflowStep } from '@longdao/contracts';

export type { WorkflowStep } from '@longdao/contracts';

export interface ProductFilters {
  categoryPath: string[];
  leaderboard: string;
  period: string;
  keyword: string;
  priceRange?: string;
}

export interface Product {
  id: string;
  name: string;
  category: string;
  subcategory: string;
  leafCategory: string;
  gmv: number;
  growth: number;
  conversionRate: number;
  sales: number;
  price?: number;
  settlement?: number;
  commissionRate?: number;
  score?: number;
  videoSettlement?: number;
  playbackSettlement?: number;
}

export interface VideoFilters {
  keyword: string;
  platform: string;
  sort: 'rank' | 'views' | 'conversion';
  favoriteOnly: boolean;
  period?: string;
  creatorLevel?: string;
  duration?: string;
}

export interface VideoMaterial {
  id: string;
  productId: string;
  title: string;
  creatorName: string;
  platform: string;
  views: number;
  conversionRate: number;
  durationSeconds: number;
  coverUrl?: string;
  sourceUrl?: string;
}

export interface AnalysisFields {
  hook: string;
  audience: string;
  direction: string;
  reason: string;
}

export interface FissionAsset {
  id: string;
  productId: string;
  videoId: string;
  version: number;
  title: string;
  previewUrl?: string;
}

export interface FissionInput {
  productId: string;
  videoId: string;
  count: number;
  analysis: AnalysisFields;
}

export interface FissionState {
  activeProductId: string;
  activeVideoId: string;
  frameIndex: number;
  storyboardStatus: AsyncTaskStatus;
  generatedVideoStatus: AsyncTaskStatus;
  generatedVideoVersion: number;
  count: number;
  advancedOpen: boolean;
  analysisByFrame: Record<string, AnalysisFields>;
  results: FissionAsset[];
  approved: boolean;
}

export interface CampaignDraft {
  accountId: string;
  productId: string;
  videoId: string;
  dailyBudget: number;
  start: string;
  end: string;
  targetRoi: number;
}

export interface Campaign extends CampaignDraft {
  id: string;
  status: 'draft' | 'ready' | 'running' | 'paused' | 'roi_alert' | 'ended';
  spend: number;
  views: number;
  conversion: number;
  roi: number;
}

export interface CampaignSummary {
  id: string;
  productId: string;
  videoId: string;
  status: string;
  budget: number;
}

export interface CampaignState {
  campaigns: CampaignSummary[];
  activeId: string | null;
}

export interface AnalyticsQuery {
  productId: string;
  period: string;
}

export interface MetricsSummary {
  gmv: number;
  orders: number;
  spend: number;
  roi: number;
  refundRate: number;
}

export interface FunnelStage {
  label: string;
  value: number;
  color: string;
}

export interface TrendSeries {
  label: string;
  points: Array<{ label: string; value: number }>;
  color: string;
}

export interface ChannelContribution {
  label: string;
  value: number;
  color: string;
}

export interface Suggestion {
  id: string;
  title: string;
  description: string;
  severity: 'info' | 'warning' | 'critical';
  applied: boolean;
}

export interface AnalyticsReport {
  summary: MetricsSummary;
  contentFunnel: FunnelStage[];
  trafficFunnel: FunnelStage[];
  roiTrend: TrendSeries[];
  channelContribution: ChannelContribution[];
  suggestions: Suggestion[];
}

export interface WorkflowState {
  version: 1;
  currentStep: WorkflowStep;
  selectedProductIds: string[];
  selectedVideoIds: string[];
  fission: FissionState;
  campaigns: CampaignState;
  analyticsProductId: string;
  filters: Record<string, string>;
}


export type PlatformAssetKind = 'image' | 'video' | 'audio' | 'document' | 'thumbnail';

export interface PlatformAsset {
  id: string;
  assetType: PlatformAssetKind;
  mimeType: string;
  byteSize: number;
  durationSeconds: number;
  status: string;
  sourceAssetId: string;
}

export interface GenerationTask {
  id: string;
  type: string;
  status: string;
  progress: number;
  productId: string;
  videoId: string;
  createdAt: string;
  updatedAt: string;
}

export interface GenerationTaskListInput {
  status?: string;
  page?: number;
  pageSize?: number;
  empty?: boolean;
  fail?: boolean;
  latencyMs?: number;
}
export interface FinanceCampaignItem {
  id: string;
  name: string;
  budget: number;
  spend: number;
  gmv: number;
  roi: number;
  status: string;
}

export interface FinanceSummary {
  budget: number;
  spend: number;
  gmv: number;
  roi: number;
}

export interface FinanceReport {
  summary: FinanceSummary;
  items: FinanceCampaignItem[];
}


export interface PlatformConnection {
  id: string;
  platformCode: string;
  displayName: string;
  status: string;
  authState: string;
  lastSyncAt: string | null;
  lastError: string | null;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface PlatformConnectionCreateInput {
  platformCode: string;
  displayName: string;
  metadata?: Record<string, unknown>;
}

export interface PlatformConnectionListInput {
  page?: number;
  pageSize?: number;
  status?: string;
  platformCode?: string;
  empty?: boolean;
  fail?: boolean;
  latencyMs?: number;
}

export interface PlatformConnectionSyncMaterialsResult {
  accepted: boolean;
  jobId: string;
  connectionId: string;
  platformCode: string;
}

export interface PlatformConnectionSyncStatus {
  id?: string;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
  details?: unknown;
}

export interface DashboardSnapshot {
  gmv: number;
  orders: number;
  spend: number;
  roi: number;
  refundRate: number;
  productCount: number;
  activeCampaignCount: number;
  pendingMaterialCount: number;
}

export interface CampaignPerformanceItem {
  id: string;
  name: string;
  status: string;
  spend: number;
  storedGmv: number;
  orders: number;
  netGmv: number;
  grossGmv: number;
  refundAmount: number;
  refundRate: number;
  roi: number;
  updatedAt: string | null;
}

export interface CampaignPerformanceSummary {
  spend: number;
  storedGmv: number;
  netGmv: number;
  grossGmv: number;
  refundAmount: number;
  refundRate: number;
  orders: number;
  roi: number;
}

export interface CampaignPerformanceReport {
  workspaceId: string;
  currency: string;
  timezone: string;
  generatedAt: string;
  summary: CampaignPerformanceSummary;
  items: CampaignPerformanceItem[];
}

export type AnalyticsViewType = 'line' | 'bar' | 'funnel' | 'table' | 'metric';

export interface AnalyticsView {
  id: string;
  workspaceId: string;
  name: string;
  viewType: AnalyticsViewType;
  config: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnalyticsViewCreateInput {
  name: string;
  viewType: AnalyticsViewType;
  config: Record<string, unknown>;
}

export interface AnalyticsViewUpdateInput {
  name?: string;
  viewType?: AnalyticsViewType;
  config?: Record<string, unknown>;
}

export interface AnalyticsViewListInput {
  page?: number;
  pageSize?: number;
  viewType?: AnalyticsViewType;
}

export interface OrderRefundInput {
  status: 'partial_refund' | 'refunded';
  refundAmount?: number;
}


export type PromptKind = 'frame-analysis' | 'storyboard' | 'product-video' | 'batch-fission' | 'review';
export type PromptStatus = 'active' | 'archived';

export interface PromptVersion {
  id: string;
  workspaceId: string;
  templateId: string;
  version: number;
  systemPrompt: string;
  userPrompt: string;
  variables: unknown[];
  changelog: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PromptTemplate {
  id: string;
  workspaceId: string;
  name: string;
  kind: PromptKind;
  description: string | null;
  status: PromptStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  versions?: PromptVersion[];
  latestVersion?: PromptVersion;
}

export interface PromptTemplateListInput {
  page?: number;
  pageSize?: number;
  kind?: PromptKind;
  status?: PromptStatus;
}

export interface PromptTemplateCreateInput {
  name: string;
  kind: PromptKind;
  description?: string;
  systemPrompt?: string;
  userPrompt?: string;
  variables?: unknown[];
  changelog?: string;
}

export interface PromptTemplateUpdateInput {
  name?: string;
  description?: string;
  status?: PromptStatus;
}

export interface PromptVersionCreateInput {
  systemPrompt?: string;
  userPrompt?: string;
  variables?: unknown[];
  changelog?: string;
}

export interface AiCostItem {
  provider: string;
  model: string;
  promptVersion: string | null;
  tasks: number;
  succeeded: number;
  failed: number;
  costAmount: number;
  costCurrency: string;
}

export interface AiCostSummary {
  totalTasks: number;
  totalSucceeded: number;
  totalFailed: number;
  totalCostAmount: number;
  currency: string;
}

export interface ReviewSummaryCategory {
  type: 'video' | 'campaign' | 'generation';
  count: number;
}

export interface ReviewSummary {
  categories: ReviewSummaryCategory[];
  total: number;
  generatedAt?: string;
}

export interface AiCostReport {
  workspaceId: string;
  generatedAt: string;
  summary: AiCostSummary;
  items: AiCostItem[];
}

export type RbacRoleScope = 'platform' | 'workspace' | 'brand' | 'resource';
export type RbacRoleStatus = 'active' | 'disabled' | 'archived';

export interface RbacRole {
  id: string;
  code: string;
  name: string;
  scope: RbacRoleScope;
  status: RbacRoleStatus;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RbacRoleCreateInput {
  code: string;
  name: string;
  scope?: RbacRoleScope;
  status?: RbacRoleStatus;
  isSystem?: boolean;
}

export interface RbacRoleBinding {
  id: string;
  workspaceId: string;
  membershipId: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  roleScope: string;
  resource: string | null;
  resourceId: string | null;
  actions: string[];
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RbacRoleBindingCreateInput {
  workspaceId: string;
  membershipId: string;
  roleId: string;
  resource?: string;
  resourceId?: string;
  actions?: string[];
  expiresAt?: string;
}

export type RbacAuditResult = 'success' | 'failure' | 'denied';

export interface RbacAuditLog {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  result: RbacAuditResult;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface RbacAuditLogListInput {
  page?: number;
  pageSize?: number;
  action?: string;
  resourceType?: string;
  actorUserId?: string;
}
