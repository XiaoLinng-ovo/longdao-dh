export type PlatformConnectionStatus = 'active' | 'revoked' | 'expired';
export type PlatformAuthState = 'disconnected' | 'authorizing' | 'authorized' | 'refresh_failed' | 'revoked';

export interface AuthorizeResult {
  authorizationUrl: string;
}

export interface SyncProductsResult {
  products: Array<Record<string, unknown>>;
  count: number;
}

export interface SyncMaterialsResult {
  materials: Array<Record<string, unknown>>;
  count: number;
}

export type PlatformOrderStatus = 'pending' | 'paid' | 'refunded' | 'partial_refund' | 'cancelled';

/**
 * 平台订单同步记录。金额使用最小货币单位整数（分），避免浮点误差；
 * 落库时统一转换为 numeric(18,2)。clickedAt / viewedAt 用于点击 7 天、
 * 曝光 1 天的归因窗口计算，缺失时归因为 unknown，绝不猜测。
 */
export interface PlatformOrderRecord {
  externalOrderId: string;
  productExternalId?: string;
  campaignExternalId?: string;
  materialExternalId?: string;
  amountMinor: number;
  refundAmountMinor?: number;
  currency?: string;
  status: PlatformOrderStatus;
  orderedAt?: string;
  clickedAt?: string;
  viewedAt?: string;
  metadata?: Record<string, unknown>;
}

export interface SyncOrdersResult {
  orders: PlatformOrderRecord[];
  count: number;
  cursor?: string | null;
  hasMore?: boolean;
}

export interface CampaignActionResult {
  success: boolean;
  campaignId: string;
  externalId: string;
  status: string;
}

export interface CampaignStatusResult {
  campaignId: string;
  externalId: string;
  status: string;
}

export interface PlatformMetricsResult {
  metrics: Record<string, unknown>;
  periodStart: string;
  periodEnd: string;
}

/**
 * 统一投放入参。所有字段均为可选，缺失时适配器必须省略对应平台字段，
 * 不得自行补默认预算、出价、素材或定向，避免伪造真实投放语义。
 */
export interface CreateCampaignInput {
  name?: string;
  campaignName?: string;
  advertiserId?: string;
  dailyBudget?: number;
  totalBudget?: number;
  bid?: number;
  targetRoi?: number;
  videoId?: string;
  videoExternalId?: string;
  materialUrl?: string;
  asset?: Record<string, unknown>;
  targeting?: Record<string, unknown>;
  startAt?: string;
  endAt?: string;
  rules?: Record<string, unknown>;
  externalId?: string;
  metadata?: Record<string, unknown>;
}

export interface PlatformAdapterContext {
  credentials?: {
    baseUrl: string;
    appId: string;
    secret: string;
    accessToken: string;
    advertiserId: string;
    redirectUri?: string;
  };
  /** External ad account id (for example the Douyin advertiser id). */
  advertiserId?: string;
  /** Internal campaign id, useful for traceability and idempotency keys. */
  campaignId?: string;
  /** External campaign id returned by the platform when the campaign was launched. */
  externalCampaignId?: string;
  periodStart?: string;
  periodEnd?: string;
  /** 订单增量同步游标, 由平台适配器返回并在下一次同步时回传。 */
  cursor?: string;
  /** 只同步该时间点之后发生变化的订单。 */
  updatedSince?: string;
  requestId?: string;
}

export interface PlatformAdapter {
  authorize(context?: PlatformAdapterContext): Promise<AuthorizeResult>;
  syncProducts(context?: PlatformAdapterContext): Promise<SyncProductsResult>;
  syncMaterials(context?: PlatformAdapterContext): Promise<SyncMaterialsResult>;
  createCampaign(input?: CreateCampaignInput, context?: PlatformAdapterContext): Promise<CampaignActionResult>;
  pauseCampaign(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignActionResult>;
  resumeCampaign(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignActionResult>;
  updateCampaignBudget(externalCampaignId: string, dailyBudget: number, context?: PlatformAdapterContext): Promise<CampaignActionResult>;
  getCampaignStatus(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignStatusResult>;
  syncMetrics(context?: PlatformAdapterContext): Promise<PlatformMetricsResult>;
  syncOrders(context?: PlatformAdapterContext): Promise<SyncOrdersResult>;
  refreshAuthorization(context?: PlatformAdapterContext): Promise<'refreshed'>;
}

export interface PlatformAdapterRegistry {
  getPlatformAdapter(platformCode: string): PlatformAdapter;
}
