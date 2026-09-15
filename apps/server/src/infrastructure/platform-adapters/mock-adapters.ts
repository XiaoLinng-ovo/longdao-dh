import type {
  AuthorizeResult,
  CampaignActionResult,
  CampaignStatusResult,
  PlatformAdapter,
  PlatformMetricsResult,
  SyncMaterialsResult,
  SyncProductsResult,
} from './types.js';

function buildMockAdapter(platformCode: string): PlatformAdapter {
  const baseUrl = `http://127.0.0.1:4000/mock-oauth/${platformCode}/authorize`;

  return {
    async authorize(): Promise<AuthorizeResult> {
      return { authorizationUrl: baseUrl };
    },
    async syncProducts(): Promise<SyncProductsResult> {
      const products = [
        {
          externalId: `${platformCode}-product-1`,
          name: `${platformCode} mock product`,
          platform: platformCode,
          price: 9900,
          status: 'active',
        },
        {
          externalId: `${platformCode}-product-2`,
          name: `${platformCode} second mock product`,
          platform: platformCode,
          price: 19900,
          status: 'active',
        },
      ];
      return { products, count: products.length };
    },
    async syncMaterials(): Promise<SyncMaterialsResult> {
      const materials = [
        {
          externalId: `${platformCode}-material-1`,
          title: `${platformCode} mock material`,
          type: 'video',
          platform: platformCode,
          status: 'ready',
        },
        {
          externalId: `${platformCode}-material-2`,
          title: `${platformCode} second mock material`,
          type: 'image',
          platform: platformCode,
          status: 'ready',
        },
      ];
      return { materials, count: materials.length };
    },
    async createCampaign(): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: `${platformCode}-campaign-created`,
        externalId: `${platformCode}-campaign-created`,
        status: 'scheduled',
      };
    },
    async pauseCampaign(): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: `${platformCode}-campaign-paused`,
        externalId: `${platformCode}-campaign-paused`,
        status: 'paused',
      };
    },
    async resumeCampaign(): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: `${platformCode}-campaign-running`,
        externalId: `${platformCode}-campaign-running`,
        status: 'running',
      };
    },
    async getCampaignStatus(): Promise<CampaignStatusResult> {
      return {
        campaignId: `${platformCode}-campaign-running`,
        externalId: `${platformCode}-campaign-running`,
        status: 'running',
      };
    },
    async syncMetrics(): Promise<PlatformMetricsResult> {
      return {
        metrics: {
          impressions: 120000,
          clicks: 4300,
          orders: 210,
          gmv: 125000,
          spend: 21000,
          conversionRate: 0.0488,
        },
        periodStart: '2026-09-01T00:00:00.000Z',
        periodEnd: '2026-09-14T23:59:59.999Z',
      };
    },
    async refreshAuthorization(): Promise<'refreshed'> {
      return 'refreshed';
    },
  };
}

export const mockPlatformAdapters: Record<string, PlatformAdapter> = {
  douyin: buildMockAdapter('douyin'),
  kuaishou: buildMockAdapter('kuaishou'),
};
