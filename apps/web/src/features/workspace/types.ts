import type { AsyncTaskStatus, WorkflowStep } from '@longdao/contracts';

export type { WorkflowStep } from '@longdao/contracts';

export interface ProductFilters {
  selectionMode?: 'creator' | 'merchant';
  industry?: string;
  categoryPath: string[];
  category?: string;
  subcategory?: string;
  leafCategory?: string;
  leaderboard: string;
  period: string;
  keyword: string;
  priceRange?: string;
}

export type ProductSelectionOptionLevel = 'industry' | 'category' | 'subcategory' | 'leaf';

export interface ProductSelectionOption {
  id: string;
  name: string;
  level: ProductSelectionOptionLevel;
  parentId?: string;
  count?: number;
}

export interface ProductSelectionCategories {
  industries: ProductSelectionOption[];
  categories: ProductSelectionOption[];
  subcategories: ProductSelectionOption[];
  leafCategories: ProductSelectionOption[];
  source: string;
  syncedAt?: string;
}

export interface ProductSelectionFilterOptions extends ProductSelectionCategories {
  periods: ProductSelectionOption[];
  leaderboards: ProductSelectionOption[];
  gmvRanges: ProductSelectionOption[];
}
export interface ProductSelectionQuery extends ProductFilters {
  page?: number;
  pageSize?: number;
  industry?: string;
}

export interface ProductSelectionPage {
  items: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  source: string;
  fallback?: boolean;
  fallbackReason?: string;
  emptyReason?: 'no_data' | 'mode_unavailable' | 'period_unavailable' | 'no_match';
  syncedAt?: string;
}

export type BuyinCollectionStatus = 'queued' | 'running' | 'importing' | 'paused' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
export type BuyinCollectionSourceMode = 'official_api' | 'browser_legacy';

export type BuyinConnectionStatus = 'disconnected' | 'pending' | 'connected' | 'permission_missing' | 'expired' | 'refresh_failed';

export interface BuyinConnection {
  status: BuyinConnectionStatus;
  displayName?: string | null;
  subjectType?: string | null;
  maskedSubjectId?: string | null;
  capabilities?: { productSearch: boolean; productDetail: boolean; sku: boolean; popularVideos: false };
  connectedAt?: string | null;
  expiresAt?: string | null;
  lastVerifiedAt?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface BuyinCollectionCategory { id: string; name: string; industryId: string; industryName: string }

export interface BuyinCollectionConfig {
  deliveryMode?: 'per-product-v1';
  industries: string;
  subcategories: string;
  productsPerTarget: number;
  videosPerProduct: number;
  creatorLevel: string;
  timeRanges: Array<'3' | '4'>;
  sort: '1' | '2';
  refreshList: boolean;
}

export interface BuyinVideoDiagnostic {
  productId: string;
  videoId: string;
  code: string;
  stage: string;
  conclusion: string;
  check: string;
  evidence?: Record<string, number>;
}

export interface BuyinCollectionRun {
  id: string;
  workspaceId: string;
  requestedBy: string | null;
  triggerSource: 'manual' | 'schedule';
  sourceMode: BuyinCollectionSourceMode;
  connectionId: string | null;
  authorizationSubjectId: string | null;
  status: BuyinCollectionStatus;
  config: BuyinCollectionConfig;
  exitCode: number | null;
  importSummary: (Record<string, unknown> & { pluginDiagnostics?: BuyinVideoDiagnostic[]; emptyPeriods?: BuyinCollectionConfig['timeRanges'] }) | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BuyinCollectionSchedule {
  workspaceId: string;
  enabled: boolean;
  dailyHour: number;
  config: BuyinCollectionConfig;
  nextRunAt: string | null;
  updatedAt: string;
}

export interface BuyinCollectionProgress {
  completedCount: number;
  totalCount: number;
  nextStart: number;
  nextEnd: number;
}

export interface BuyinCollectionOverview {
  enabled: boolean;
  canManage: boolean;
  latestRun: BuyinCollectionRun | null;
  schedule: BuyinCollectionSchedule | null;
  progress: BuyinCollectionProgress;
}

export interface ProductSelectionSnapshot {
  resourceCenter?: {saved:boolean;ready:number;pending:number;missing:number;failed:number};
  id: string;
  workspaceId: string;
  name: string | null;
  productIds: string[];
  filters: Record<string, unknown>;
  sourcePeriod: string | null;
  createdBy: string;
  createdAt: string;
}

export interface Product {
  id: string;
  name: string;
  category: string;
  subcategory: string;
  leafCategory: string;
  gmv: number | null;
  growth: number | null;
  conversionRate: number | null;
  sales: number | null;
  price?: number | null;
  settlement?: number | null;
  commissionRate?: number | null;
  score?: number | null;
  imageUrl?: string | null;
  source?: string;
  metadata?: Record<string, unknown>;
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
  reviewStatus?: 'pending' | 'approved' | 'rejected';
  productIds?: string[];
}

export interface VideoListOptions {
  signal?: AbortSignal;
  onProgress?(items: VideoMaterial[]): void;
}

export interface VideoMaterial {
  id: string;
  ingestState?: 'workspace_ready' | 'workspace_linked' | 'shared_ready' | 'shared_preview' | 'not_ready';
  assetId?: string;
  originalSourceUrl?: string;
  previewUrl?: string;
  mediaValidated?: boolean;
  productId: string;
  title: string;
  creatorName: string;
  platform: string;
  views: number;
  conversionRate: number;
  durationSeconds: number;
  coverUrl?: string;
  conversionRateRaw?: string;
  sourceUrl?: string;
  reviewStatus?: 'pending' | 'approved' | 'rejected';
  generationTaskId?: string;
  mediaRendered?: boolean;
  score?: number;
  scoreEstimated?: boolean;
  scoreMissingFields?: string[];
  settlementPerThousandPlays?: number | null;
  creatorFollowersScore?: number | null;
  settlementPerThousandPlaysScore?: number | null;
  conversionSortValue?: number | null;
  selectionRuleStatus?: string;
  selectionRulePending?: string[];
  topFiveQualified?: boolean;
  copyrightStatus?: 'safe' | 'review' | 'risk' | 'unknown';
  copyrightHint?: string;
  scriptHooks?: string[];
  generationBasis?: { mediaDuration?: { targetSeconds: number; measuredSeconds: number; adjusted: boolean }; audioSource: 'model-native' | 'tts'; storyboardRevision?: number; confirmedAt?: string; scriptValidation: 'passed' | 'human-approved' | 'not-requested' | 'warning' | 'unknown'; checkWarnings?: {code:string;shotIndex:number;stage:string}[]; qualityWarnings?: {shotIndex:number;dimension:string;reason:string}[]; visualValidation: 'not-assessed' | 'sampled-qualified' | 'sampled-qualified-with-warnings' };
  spokenScript?: string;
  publishCopy?: string;
  /** Selected platform records linked to this source material; source productId is preserved. */
  matchedProductIds?: string[];
  matchBasis?: 'product_id' | 'product_url' | 'exact_title_category';
  /** Optional fields for imported link-only materials. */
  categoryPath?: string;
  productName?: string;
  productUrl?: string;
  videoRank?: number;
  collectionMethod?: string;
  sourceVideoId?: string;
  downloadStatus?: 'downloaded' | 'link_only' | 'failed' | string;
}

export interface AnalysisFields {
  hook: string;
  audience: string;
  direction: string;
  reason: string;
}

export interface FissionAsset {
  id: string;
  productId?: string;
  videoId: string;
  version: number;
  title: string;
  previewUrl?: string;
}

export interface FissionInput {
  productId?: string;
  recreationSessionId?: string;
  videoId: string;
  count: number;
  analysis: AnalysisFields;
  analysisTaskId?: string;
  storyboardTaskId?: string;
  renderMode?: 'source-remix' | 'ai-original';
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

export interface CampaignRules {
  stopLoss: boolean;
  autoScale: boolean;
  stopLossThreshold?: {
    spend?: number;
    roi?: number;
    durationHours?: number;
  };
  autoScaleThreshold?: {
    roiMultiplier?: number;
    maxBudgetIncreasePercent?: number;
  };
}

export interface CampaignDraft {
  accountId: string;
  productId: string;
  videoId: string;
  dailyBudget: number;
  start: string;
  end: string;
  targetRoi: number;
  rules?: CampaignRules;
}

export interface Campaign extends CampaignDraft {
  id: string;
  status: 'draft' | 'ready' | 'running' | 'paused' | 'roi_alert' | 'ended';
  spend: number;
  views: number;
  conversion: number;
  roi: number;
  rules?: CampaignRules;
}

export type CampaignMetricStatus = 'realtime' | 'delayed' | 'estimated' | 'final';

export interface CampaignMetricSummary {
  id: string;
  campaignId: string;
  periodStart: string;
  periodEnd: string;
  metrics: {
    impressions?: number;
    clicks?: number;
    orders?: number;
    gmv?: number;
    spend?: number;
    conversionRate?: number;
  };
  source: string;
  status: CampaignMetricStatus | string;
  capturedAt: string;
}

export interface CampaignMetricListInput {
  page?: number;
  pageSize?: number;
  periodStart?: string;
  periodEnd?: string;
}

export interface CampaignRuleDecision {
  evaluatedAt: string;
  spend: number;
  gmv: number;
  roi: number;
  targetRoi: number;
  stopLossTriggered: boolean;
  autoScaleTriggered: boolean;
  nextStatus: string | null;
  allowedBudgetIncreasePercent: number;
  appliedAction?: 'auto_pause' | 'auto_scale' | null;
  previousBudget?: number;
  nextBudget?: number | null;
  externalActionStatus?: string | null;
  executionError?: string | null;
}
export interface CampaignSummary {
  id: string;
  name?: string;
  productId: string;
  videoId: string;
  status: string;
  budget: number;
  spend?: number;
  gmv?: number;
  roi?: number;
  targetRoi?: number;
  startAt?: string;
  endAt?: string;
  accountId?: string;
  syncStatus?: string | null;
  views?: number;
  clicks?: number;
  conversion?: number;
  rules?: CampaignRules | null;
  ruleDecision?: CampaignRuleDecision | null;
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
  contentConversionRate?: number;
  budgetUsageRate?: number;
  materialOutputEfficiency?: number;
  budget?: number;
  approvedMaterials?: number;
  generationTasks?: number;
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

export type MetricFreshness = 'realtime' | 'delayed' | 'estimated';

export interface MetricMeta {
  key: string;
  name: string;
  formula: string;
  unit: string;
  period: string;
  source: string;
  updatedAt: string | null;
  freshness: MetricFreshness;
  realtime: boolean;
}

export interface AnalyticsMeta {
  period: string;
  periodStart: string;
  periodEnd: string;
  timezone: string;
  currency: string;
  generatedAt: string;
  metrics: {
    overallRoi: MetricMeta;
    contentConversionRate: MetricMeta;
    budgetUsageRate: MetricMeta;
    materialOutputEfficiency: MetricMeta;
  };
}

export interface AnalyticsReport {
  summary: MetricsSummary;
  contentFunnel: FunnelStage[];
  trafficFunnel: FunnelStage[];
  roiTrend: TrendSeries[];
  channelContribution: ChannelContribution[];
  suggestions: Suggestion[];
  meta?: AnalyticsMeta;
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
  resourceCenterSaved?: boolean;
  resourceCenterTitle?: string;
}

export interface PlatformAssetUploadInput {
  assetType: PlatformAssetKind;
  mimeType: string;
  objectKey: string;
}

export interface PlatformAssetUploadUrl {
  uploadUrl: string;
  expiresInSeconds: number;
  objectKey: string;
  method: string;
  headers?: Record<string, string>;
}

export interface PlatformAssetStatusInput {
  status: 'ready' | 'processing' | 'failed' | 'invalid';
}

export interface GenerationTask {
  id: string;
  productName?: string;
  videoTitle?: string;
  type: string;
  status: string;
  progress: number;
  progressInfo?: unknown;
  productId: string;
  videoId: string;
  createdAt: string;
  updatedAt: string;
  outputAssetId?: string;
  inputAssetId?: string;
  provider?: string;
  model?: string;
  promptVersion?: string;
  providerResult?: unknown;
  videoAttempt?: { model: string; sourceName?: string | null; sourceRevision?: number | null; stage: string; httpStatus?: number; upstreamCode?: string; upstreamRequestId?: string } | null;
  videoConfigurationUpdated?: boolean;
  nativeShotsAvailable?: boolean;
  costAmount?: number;
  costCurrency?: string;
  errorCode?: string;
  errorMessage?: string;
  parameters?: Record<string, unknown>;
  batchId?: string;
  batchItemId?: string;
  batchDeleted?: boolean;
}
export interface GenerationVersion {
  id: string;
  taskId: string;
  version: number;
  origin?: 'generated' | 'manual-edit';
  provider?: string;
  model?: string;
  promptVersion?: string;
  inputAssetIds: string[];
  outputAssetIds: string[];
  parameters: Record<string, unknown>;
  cost?: number;
  createdBy?: string;
  createdAt: string;
}
export interface GenerationTaskListInput {
  type?: string;
  status?: string;
  page?: number;
  pageSize?: number;
  empty?: boolean;
  fail?: boolean;
  latencyMs?: number;
}
export interface GenerationVersionCreateInput {
  parameters: Record<string, unknown>;
  provider?: string;
  model?: string;
  promptVersion?: string;
  inputAssetIds?: string[];
  outputAssetIds?: string[];
  cost?: number;
}
export interface GenerationTaskCreateInput {
  type: 'frame-analysis' | 'storyboard' | 'product-video' | 'batch-fission';
  productId?: string;
  videoId?: string;
  inputAssetId?: string;
  parameters?: Record<string, unknown>;
  provider?: string;
  model?: string;
  promptVersion?: string;
  async?: boolean;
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

export interface PlatformConnectionOrderSyncResult {
  connectionId: string;
  platformCode: string;
  cursor: string | null;
  hasMore: boolean;
  result: {
    received: number;
    imported: number;
    updated: number;
    skipped: number;
    attributed: number;
    unAttributed: number;
    refunds: number;
  };
}

export interface PlatformConnectionSyncMaterialsResult {
  accepted: boolean;
  jobId: string;
  connectionId: string;
  platformCode: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  timezone: string;
  role: string;
}

export type PlatformUserStatus = 'active' | 'suspended';

export interface PlatformAdminUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  status: PlatformUserStatus;
  lifecycleStatus?: 'active' | 'closure_pending' | 'closed';
  canUsePlatform: boolean;
  canGenerateVideo: boolean;
  videoGenerationLimit: number | null;
  videoGenerationUsed: number;
  workspaceId: string | null;
  workspaceName: string | null;
  role: string;
}

export interface PlatformAdminUserPageInput {page:number;pageSize:number;search?:string;status?:string;role?:string}
export interface PlatformAdminUserPage {items:PlatformAdminUser[];total:number;page:number;pageSize:number;summary:{total:number;available:number;generating:number;administrators:number}}

export interface PlatformAdminUserUpdateInput {
  reason?: string;
  confirmTakeover?: boolean;
  commandKey?: string;
  status?: PlatformUserStatus;
  canUsePlatform?: boolean;
  canGenerateVideo?: boolean;
  videoGenerationLimit?: number | null;
  videoGenerationUsed?: number;
}

export interface PlatformAiConfig {
  baseUrl: string;
  model: string | null;
  enabled: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string;
}
export type PlatformAiCapability = 'storyboard' | 'video_analysis' | 'video_generation' | 'transcription' | 'speech' | 'transcript_proofread' | 'reference_image_edit';
export interface PlatformAiModelSource {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  voice: string;
  hasApiKey: boolean;
  revision?: number;
  updatedAt?: string;
  usable?: boolean;
}
export interface PlatformAiCapabilityConfig extends PlatformAiConfig {
  capability: PlatformAiCapability;
  voice: string;
  configured?: boolean;
  sources?: PlatformAiModelSource[];
  suggestedSourceConfigId?: string;
  sourceConfigId?: string | null;
  sourceName?: string | null;
  sourceRevision?: number | null;
  configUpdatedAt?: string | null;
  sourceStatus?: 'bound' | 'legacy' | 'unavailable' | 'incomplete' | 'unconfigured';
}
export interface PlatformAiCapabilityInput {
  enabled: boolean;
  voice?: string;
  sourceConfigId?: string | null;
}
export type AdAccountStatus = 'active' | 'paused' | 'revoked';

export interface AdAccount {
  id: string;
  workspaceId: string;
  platform: string;
  externalAccountId: string;
  displayName: string;
  status: AdAccountStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AdAccountCreateInput {
  platform: string;
  externalAccountId: string;
  displayName: string;
  metadata?: Record<string, unknown>;
}

export interface AdAccountUpdateInput {
  status?: AdAccountStatus;
  displayName?: string;
  metadata?: Record<string, unknown>;
}

export interface AdAccountListInput {
  page?: number;
  pageSize?: number;
  platform?: string;
  status?: string;
  empty?: boolean;
  fail?: boolean;
  latencyMs?: number;
}

export interface AdflowIntelligenceInput {
  productId: string;
  videoId?: string;
  budget?: number;
}

export interface AdflowAudienceInsight {
  primaryAudience: string;
  genderRatio: number;
  coreInterests: string[];
  activeHours: string[];
  basis: string[];
}

export interface AdflowBudgetAllocation {
  label: string;
  percentage: number;
  amount: number;
  color: string;
  reason: string;
}

export interface AdflowIntelligence {
  generatedAt: string;
  productTitle: string;
  videoTitle: string | null;
  suggestedDailyBudget: number;
  suggestedTargetRoi: number;
  audience: AdflowAudienceInsight;
  allocation: AdflowBudgetAllocation[];
  rationale: string[];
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

export type MetricAggregation = 'sum' | 'count';

export type MetricDimension = 'campaign_id' | 'product_id' | 'platform' | 'source_platform' | 'status' | 'task_type';

export interface MetricAggregationRow {
  dimensions: Partial<Record<MetricDimension, string | null>>;
  value: number;
  minorValue: number | null;
}

export interface MetricAggregationMetric {
  key: string;
  name: string;
  formula: string;
  unit: string;
  aggregation: MetricAggregation;
  currency: string;
  timezone: string;
  source: string;
  attributionWindow: string;
  dedupRule: string;
  refundHandling: string;
  freshness: MetricMeta['freshness'];
}

export interface MetricAggregationResult {
  metric: MetricAggregationMetric;
  dimensions: MetricDimension[];
  rows: MetricAggregationRow[];
  totalRow: MetricAggregationRow;
  warnings: string[];
  generatedAt: string;
  query: {
    workspaceId: string;
    from: string | null;
    to: string | null;
    groupBy: MetricDimension[];
    connectionId: string | null;
    productId: string | null;
    campaignId: string | null;
  };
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


export type AiModelProvider = 'openai-compatible';

export interface AiModelConfig {
  id: string;
  workspaceId: string;
  name: string;
  provider: AiModelProvider;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  model: string | null;
  enabled: boolean;
  isDefault: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  revision?: number;
  boundCapabilities?: PlatformAiCapability[];
}

export interface AiModelConfigCreateInput {
  name: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  enabled?: boolean;
  isDefault?: boolean;
}

export interface AiModelConfigUpdateInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  enabled?: boolean;
  isDefault?: boolean;
  confirmSharedChange?: boolean;
}

export interface AiModelListResult {
  id: string;
  ownedBy: string | null;
  created: number | null;
}

export interface AiModelTestModelsInput {
  baseUrl: string;
  apiKey: string;
}

export interface AiModelTestModelsResult {
  provider: AiModelProvider;
  models: AiModelListResult[];
}

export interface AiModelConnectionTestResult {
  provider: AiModelProvider;
  durationMs: number;
  model: string | null;
  modelAvailable: boolean | null;
  modelCount: number;
}

export type WorkspaceRole = 'brand_operator' | 'reviewer' | 'agency_operator' | 'platform_admin';

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  role: string;
  createdAt: string;
}

export interface WorkspaceMemberCreateInput {
  email: string;
  role: WorkspaceRole;
}

export interface WorkspaceMemberUpdateInput {
  role: WorkspaceRole;
}


export interface BrandSummary {
  id: string;
  workspaceId: string;
  name: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface BrandCreateInput {
  name: string;
  metadata?: Record<string, unknown>;
}


export type BrandAccessAction = 'read' | 'write' | 'manage';

export interface BrandAccessGrantRecord {
  id: string;
  grantorWorkspaceId: string;
  grantingWorkspaceId: string;
  granteeWorkspaceId: string;
  brandId: string;
  brandName: string;
  resourceScope: string;
  actions: BrandAccessAction[];
  startsAt: string;
  endsAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BrandAccessGrantListInput {
  page?: number;
  pageSize?: number;
  brandId?: string;
  activeOnly?: boolean;
}

export interface BrandAccessGrantCreateInput {
  granteeWorkspaceId: string;
  brandId: string;
  actions: BrandAccessAction[];
  startsAt: string;
  endsAt: string;
  resource?: string;
  resourceId?: string;
}

export type BackendSettingsSection = 'general' | 'data-sources' | 'business-rules' | 'security';

export interface BackendGeneralSettings {
  platformName: string;
  timezone: string;
  currency: 'CNY' | 'USD';
  refreshIntervalMinutes: number;
}

export interface BackendDataSourceSettings {
  productSelectionSource: 'mock' | 'juliang_baiying' | 'doubao_search';
  thirdPartyEnabled: boolean;
}

export interface BackendBusinessRuleSettings {
  stopLossSpend: number;
  stopLossRoi: number;
  autoScaleMultiplier: number;
  maxBudgetIncreasePercent: number;
  maxFissionCount: number;
  attributionClickWindowDays: number;
  attributionViewWindowDays: number;
}

export interface BackendSecuritySettings {
  auditRetentionDays: number;
  passwordMinLength: number;
}

export interface BackendSecretStatus {
  configured: boolean;
  maskedValue: string;
  updatedAt: string | null;
}

export interface BackendApiCredentialProvider {
  enabled: boolean;
  publicConfig: Record<string, unknown>;
  secrets: Record<string, BackendSecretStatus>;
}

export interface BackendApiCredentialsSnapshot {
  providers: {
    juliang_baiying: BackendApiCredentialProvider;
    doubao_search: BackendApiCredentialProvider;
    douyin_marketing: BackendApiCredentialProvider;
  };
}

export interface BackendSettingsSections {
  general: BackendGeneralSettings;
  'data-sources': BackendDataSourceSettings;
  'api-credentials': {
    providers: Record<string, {
      enabled: boolean;
      publicConfig: Record<string, unknown>;
    }>;
  };
  'business-rules': BackendBusinessRuleSettings;
  security: BackendSecuritySettings;
}

export interface BackendSettingsSystemStatus {
  database: { configured: boolean; status: 'connected' | 'not_configured' | 'unavailable' };
  redis: { configured: boolean; status: string };
  workers: { enabled: boolean; status: string };
  storage: { configured: boolean; provider: string; bucket: string; endpointConfigured: boolean };
  queues: Array<{ name: string; configured: boolean }>;
}

export interface BackendSettingsSnapshot {
  workspaceId: string;
  generatedAt: string;
  sections: BackendSettingsSections;
  dataSourceStatus: {
    juliangBaiying: {
      enabled: boolean;
      baseUrl: string;
      baseUrlConfigured: boolean;
      accessToken: { configured: boolean; masked: string };
    };
    doubaoSearch: {
      enabled: boolean;
      baseUrl: string;
      baseUrlConfigured: boolean;
      endpoint: string;
      model: string;
      apiKey: { configured: boolean; masked: string };
    };
    thirdPartyEnabled: boolean;
  };
  system: BackendSettingsSystemStatus;
}

export interface BackendPublicSettings {
  general: BackendGeneralSettings;
  dataSources: BackendDataSourceSettings;
  generatedAt: string;
}

export type BackendSettingsUpdateInput<K extends BackendSettingsSection = BackendSettingsSection> =
  K extends keyof BackendSettingsSections ? BackendSettingsSections[K] : never;

export interface BackendSettingsTestResult {
  target: 'database' | 'redis' | 'storage';
  ok: boolean;
  message: string;
}

export type BuyinBrowserLogin = {
  id: string;
  status: 'disconnected' | 'starting' | 'waiting' | 'ready' | 'failed';
  busy: boolean;
  dedicated?: true;
  expiresAt?: string;
  image?: string;
  width?: number;
  height?: number;
  error?: string;
};

export type BuyinBrowserLoginCommand = { type: 'refresh' } | { type: 'pointer'; phase: 'down' | 'move' | 'up' | 'cancel'; x: number; y: number } | { type: 'click'; x: number; y: number } | { type: 'drag'; x: number; y: number; endX: number; endY: number } | { type: 'text'; text: string };
