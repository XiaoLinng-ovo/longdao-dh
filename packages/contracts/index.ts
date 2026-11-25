// Stable shared contracts for the Phase 1-05B organization model.

export type EntityId = string;
export type ISODateString = string;

export type GroupStatus = 'active' | 'suspended' | 'archived';
export type CompanyStatus = 'active' | 'suspended' | 'archived';
export type ProjectStatus = 'active' | 'suspended' | 'archived';
export type MembershipStatus = 'invited' | 'active' | 'suspended' | 'left' | 'revoked';
export type GroupMembershipStatus = 'active' | 'suspended' | 'revoked';
export type RoleStatus = 'active' | 'disabled' | 'archived';
export type RoleScope = 'platform' | 'organization' | 'group' | 'company' | 'project';
export type WorkspaceType = 'platform' | 'group' | 'company' | 'project';
export type AuthorizedTenantScope =
  | {
      scopeType: 'platform';
      groupId: null;
      companyId: null;
      projectId: null;
    }
  | {
      scopeType: 'group';
      groupId: EntityId;
      companyId: null;
      projectId: null;
    }
  | {
      scopeType: 'company';
      groupId: EntityId | null;
      companyId: EntityId;
      projectId: null;
    }
  | {
      scopeType: 'project';
      groupId: EntityId | null;
      companyId: EntityId;
      projectId: EntityId;
    };

export interface Group {
  id: EntityId;
  code: string;
  name: string;
  status: GroupStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Company {
  id: EntityId;
  code: string;
  name: string;
  status: CompanyStatus;
  projectIsolationEnabled: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Project {
  id: EntityId;
  companyId: EntityId;
  code: string;
  name: string;
  status: ProjectStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface CompanyMembership {
  id: EntityId;
  userId: EntityId;
  companyId: EntityId;
  status: MembershipStatus;
  invitedAt: ISODateString | null;
  joinedAt: ISODateString | null;
  leftAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface GroupMembership {
  id: EntityId;
  userId: EntityId;
  groupId: EntityId;
  status: GroupMembershipStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Role {
  id: EntityId;
  code: string;
  name: string;
  scope: RoleScope;
  status: RoleStatus;
  isSystem: boolean;
  groupId: EntityId | null;
  companyId: EntityId | null;
  projectId: EntityId | null;
  createdAt: ISODateString;
}

export interface WorkspaceContext {
  type: WorkspaceType;
  groupId: EntityId | null;
  companyId: EntityId | null;
  membershipId: EntityId | null;
  projectId: EntityId | null;
  /** The concrete workspace selected for the current request. */
  workspaceId?: EntityId;
  userId?: EntityId;
  organizationId?: EntityId | null;
}

export interface Workspace {
  type: WorkspaceType;
  id: EntityId;
  name: string;
  code: string;
  group: { id: EntityId; name: string; code: string } | null;
  company: { id: EntityId; name: string; code: string } | null;
  project: { id: EntityId; name: string; code: string } | null;
  membershipId: EntityId | null;
}

export type ActiveWorkspace = Workspace | null;
// Frontend workflow primitives are kept alongside the shared API contracts.
// AppRole is distinct from the persisted organization Role entity.
export type AppRole = 'brand_operator' | 'agency_operator' | 'tenant_admin' | 'platform_admin';
export type WorkflowStep = 'product' | 'video' | 'fission' | 'adflow' | 'analysis';
export type AsyncTaskStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface ProductRef { id: string; name: string; category: string; }
export interface VideoRef { id: string; title: string; productId: string; creatorName: string; }
export interface CampaignRef { id: string; productId: string; videoId: string; status: string; }

// ---------------------------------------------------------------------------
// Versioned API and business contracts. These types are intentionally kept
// transport-friendly so the web app, server and workers can share them.
// ---------------------------------------------------------------------------

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiResponse<T> {
  data: T | null;
  error: ApiError | null;
  requestId: string;
}

export interface PageInfo {
  page: number;
  pageSize: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage?: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  pageInfo: PageInfo;
}

export type MembershipKind = 'user' | 'service_account';

export interface Membership {
  id: EntityId;
  userId: EntityId;
  workspaceId: EntityId;
  status: MembershipStatus;
  kind?: MembershipKind;
  invitedAt?: ISODateString | null;
  joinedAt?: ISODateString | null;
  leftAt?: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export type PermissionAction =
  | 'read'
  | 'create'
  | 'update'
  | 'delete'
  | 'approve'
  | 'publish'
  | 'manage';

export type PermissionResource =
  | 'workspace'
  | 'brand'
  | 'product'
  | 'video_material'
  | 'generation_task'
  | 'campaign'
  | 'analytics'
  | 'finance';

export interface RoleBinding {
  id: EntityId;
  membershipId: EntityId;
  workspaceId: EntityId;
  roleId: EntityId;
  resource?: PermissionResource | null;
  resourceId?: EntityId | null;
  actions: PermissionAction[];
  createdAt: ISODateString;
  expiresAt?: ISODateString | null;
}

export interface BrandAccessGrant {
  id: EntityId;
  brandId: EntityId;
  grantingWorkspaceId: EntityId;
  granteeWorkspaceId: EntityId;
  actions: PermissionAction[];
  startsAt: ISODateString;
  endsAt?: ISODateString | null;
  revokedAt?: ISODateString | null;
  createdBy: EntityId;
  createdAt: ISODateString;
}

export interface ProductMetric {
  id?: EntityId;
  productId: EntityId;
  periodStart: ISODateString;
  periodEnd: ISODateString;
  gmv: number;
  sales: number;
  conversionRate: number;
  growthRate: number;
  settlement?: number;
  commissionRate?: number;
  score?: number;
  source?: string;
  capturedAt: ISODateString;
}

export interface Product {
  id: EntityId;
  workspaceId: EntityId;
  brandId?: EntityId | null;
  name: string;
  category: string;
  subcategory?: string;
  leafCategory?: string;
  price?: number;
  currency?: string;
  externalPlatform?: string;
  externalId?: string;
  metrics?: ProductMetric;
  createdAt?: ISODateString;
  updatedAt?: ISODateString;
}

export interface SelectionSnapshot {
  id: EntityId;
  workspaceId: EntityId;
  name?: string;
  productIds: EntityId[];
  filters: Record<string, unknown>;
  sourcePeriod?: string;
  createdBy: EntityId;
  createdAt: ISODateString;
}

export type VideoReviewStatus = 'pending' | 'approved' | 'rejected';

export interface VideoMaterial {
  id: EntityId;
  workspaceId: EntityId;
  productId?: EntityId | null;
  title: string;
  creatorId?: EntityId | null;
  creatorName: string;
  platform: string;
  views: number;
  conversionRate: number;
  durationSeconds: number;
  coverUrl?: string;
  sourceUrl?: string;
  reviewStatus?: VideoReviewStatus;
  createdAt?: ISODateString;
  updatedAt?: ISODateString;
}

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export type GenerationTaskType =
  | 'frame-analysis'
  | 'storyboard'
  | 'product-video'
  | 'batch-fission';

export interface GenerationVersionCreateInput {
  parameters: Record<string, unknown>;
  provider?: string;
  model?: string;
  promptVersion?: string;
  inputAssetIds?: EntityId[];
  outputAssetIds?: EntityId[];
  cost?: number;
}

export interface GenerationTask {
  id: EntityId;
  workspaceId: EntityId;
  type: GenerationTaskType;
  status: TaskStatus;
  progress: number;
  idempotencyKey?: string;
  inputAssetIds?: EntityId[];
  productId?: EntityId | null;
  videoId?: EntityId | null;
  currentVersionId?: EntityId | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryCount?: number;
  createdBy: EntityId;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface GenerationVersion {
  id: EntityId;
  taskId: EntityId;
  version: number;
  origin?: 'generated' | 'manual-edit';
  provider: string;
  model: string;
  promptVersion?: string;
  inputAssetIds: EntityId[];
  outputAssetIds: EntityId[];
  parameters?: Record<string, unknown>;
  cost?: number;
  createdAt: ISODateString;
}

export type CampaignStatus =
  | 'draft'
  | 'pending_review'
  | 'approved'
  | 'active'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'rejected';

export interface Campaign {
  id: EntityId;
  workspaceId: EntityId;
  brandId?: EntityId | null;
  adAccountId?: EntityId | null;
  productId: EntityId;
  videoId?: EntityId | null;
  name: string;
  status: CampaignStatus;
  dailyBudget: number;
  totalBudget?: number | null;
  targetRoi?: number | null;
  startAt?: ISODateString | null;
  endAt?: ISODateString | null;
  spend?: number;
  gmv?: number;
  createdBy: EntityId;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface AnalyticsMetricValue {
  value: number;
  unit?: string;
  source?: string;
  updatedAt?: ISODateString;
}

export interface AnalyticsReport {
  workspaceId: EntityId;
  periodStart: ISODateString;
  periodEnd: ISODateString;
  currency?: string;
  metrics: Record<string, AnalyticsMetricValue>;
  dimensions?: Record<string, unknown>;
  generatedAt: ISODateString;
}

export type CampaignCommand =
  | 'submitForReview'
  | 'approve'
  | 'reject'
  | 'launch'
  | 'pause'
  | 'resume'
  | 'complete';

// ---------------------------------------------------------------------------
// API contracts for the extended catalog, workflow, finance and outbox layers.
// ---------------------------------------------------------------------------

export type CategoryStatus = 'active' | 'archived';

export interface Category {
  id: EntityId;
  workspaceId: EntityId;
  parentId?: EntityId | null;
  name: string;
  slug: string;
  level: number;
  sortOrder: number;
  status: CategoryStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Channel {
  id: EntityId;
  workspaceId: EntityId;
  code: string;
  name: string;
  status: 'active' | 'archived';
  metadata: Record<string, unknown>;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Creator {
  id: EntityId;
  workspaceId: EntityId;
  externalId?: string | null;
  displayName: string;
  platform: string;
  tier?: string | null;
  followerCount: number;
  metadata: Record<string, unknown>;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface MaterialMetric {
  id: EntityId;
  workspaceId: EntityId;
  videoMaterialId: EntityId;
  periodStart: string;
  periodEnd: string;
  metrics: Record<string, unknown>;
  capturedAt: ISODateString;
}

export interface AdAccount {
  id: EntityId;
  workspaceId: EntityId;
  platform: string;
  externalAccountId: string;
  displayName: string;
  status: 'active' | 'paused' | 'revoked';
  metadata: Record<string, unknown>;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Budget {
  id: EntityId;
  workspaceId: EntityId;
  campaignId: EntityId;
  channel: string;
  amount: number;
  spent: number;
  startAt?: ISODateString | null;
  endAt?: ISODateString | null;
  status: 'active' | 'paused' | 'closed';
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface CampaignMetric {
  id: EntityId;
  workspaceId: EntityId;
  campaignId: EntityId;
  periodStart: string;
  periodEnd: string;
  metrics: Record<string, unknown>;
  source: string;
  status: 'realtime' | 'delayed' | 'estimated' | 'final';
  capturedAt: ISODateString;
}

export type OrderStatus = 'pending' | 'paid' | 'refunded' | 'partial_refund' | 'cancelled';

export interface Order {
  id: EntityId;
  workspaceId: EntityId;
  platform: string;
  externalOrderId: string;
  productId?: EntityId | null;
  campaignId?: EntityId | null;
  amount: number;
  currency: string;
  status: OrderStatus;
  refundAmount: number;
  orderedAt?: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export type AttributionType = 'click' | 'view' | 'manual' | 'unknown';

export interface AttributionRecord {
  id: EntityId;
  workspaceId: EntityId;
  orderId: EntityId;
  campaignId?: EntityId | null;
  videoMaterialId?: EntityId | null;
  clickWindowDays: number;
  viewWindowDays: number;
  attributionType: AttributionType;
  attributedAt: ISODateString;
  metadata: Record<string, unknown>;
  createdAt: ISODateString;
}

export type WorkflowStatus = 'draft' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type WorkflowStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

export interface WorkflowStepRecord {
  id: EntityId;
  workflowId: EntityId;
  stepOrder: number;
  stepType: string;
  status: WorkflowStepStatus;
  inputRefs: Record<string, unknown>;
  outputRefs: Record<string, unknown>;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: ISODateString | null;
  completedAt?: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Workflow {
  id: EntityId;
  workspaceId: EntityId;
  type: string;
  status: WorkflowStatus;
  currentStepId?: EntityId | null;
  productId?: EntityId | null;
  videoId?: EntityId | null;
  campaignId?: EntityId | null;
  createdBy: EntityId;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  steps?: WorkflowStepRecord[];
}

export type OutboxEventStatus = 'pending' | 'published' | 'failed' | 'dead';

export interface OutboxEvent {
  id: EntityId;
  workspaceId: EntityId;
  topic: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attempts: number;
  availableAt: ISODateString;
  lastError?: string | null;
  dispatchKey?: string | null;
  idempotencyKey?: string | null;
  createdAt: ISODateString;
  publishedAt?: ISODateString | null;
}
