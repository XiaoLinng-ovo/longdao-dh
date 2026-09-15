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

export interface PlatformAdapter {
  authorize(): Promise<AuthorizeResult>;
  syncProducts(): Promise<SyncProductsResult>;
  syncMaterials(): Promise<SyncMaterialsResult>;
  createCampaign(input?: Record<string, unknown>): Promise<CampaignActionResult>;
  pauseCampaign(externalCampaignId?: string): Promise<CampaignActionResult>;
  resumeCampaign(externalCampaignId?: string): Promise<CampaignActionResult>;
  getCampaignStatus(externalCampaignId?: string): Promise<CampaignStatusResult>;
  syncMetrics(): Promise<PlatformMetricsResult>;
  refreshAuthorization(): Promise<'refreshed'>;
}

export interface PlatformAdapterRegistry {
  getPlatformAdapter(platformCode: string): PlatformAdapter;
}
