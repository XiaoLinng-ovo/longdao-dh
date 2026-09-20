import type {
  AuthorizeResult,
  CampaignActionResult,
  CampaignStatusResult,
  CreateCampaignInput,
  PlatformAdapter,
  PlatformMetricsResult,
  PlatformOrderStatus,
  SyncMaterialsResult,
  SyncOrdersResult,
  SyncProductsResult,
} from './types.js';

const MOCK_ORDER_STATUSES: PlatformOrderStatus[] = ['paid', 'refunded', 'partial_refund'];
const mockCampaignLaunchPayloads: Record<string, CreateCampaignInput[]> = {};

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
          creatorName: '小敏的美妆日记',
          views: 3800000,
          conversionRate: 8.9,
          durationSeconds: 42,
          score: 96,
          copyrightStatus: 'safe',
          copyrightHint: '已授权，可直接用于混剪',
          productExternalId: `${platformCode}-product-1`,
        },
        {
          externalId: `${platformCode}-material-2`,
          title: `${platformCode} second mock material`,
          type: 'image',
          platform: platformCode,
          status: 'ready',
          creatorName: '户外研究所',
          views: 1800000,
          conversionRate: 6.4,
          durationSeconds: 62,
          score: 89,
          copyrightStatus: 'risk',
          copyrightHint: '检测到品牌竞品镜头，建议替换',
          productExternalId: `${platformCode}-product-2`,
        },
      ];
      return { materials, count: materials.length };
    },
    async syncOrders(): Promise<SyncOrdersResult> {
      const orders = MOCK_ORDER_STATUSES.map((status, index) => {
        const sequence = index + 1;
        const amountMinor = 9900 + index * 10000;
        const refundAmountMinor = status === 'paid'
          ? 0
          : status === 'refunded'
            ? amountMinor
            : Math.floor(amountMinor / 2);
        return {
          externalOrderId: `${platformCode}-order-${sequence}`,
          productExternalId: `${platformCode}-product-${sequence % 2 + 1}`,
          campaignExternalId: `${platformCode}-campaign-created`,
          materialExternalId: `${platformCode}-material-${sequence % 2 + 1}`,
          amountMinor,
          refundAmountMinor,
          currency: 'CNY',
          status,
          orderedAt: `2026-09-${String(10 + index).padStart(2, '0')}T08:00:00.000Z`,
          clickedAt: `2026-09-${String(9 + index).padStart(2, '0')}T12:30:00.000Z`,
          viewedAt: `2026-09-${String(9 + index).padStart(2, '0')}T12:00:00.000Z`,
          metadata: {
            platform: platformCode,
            mock: true,
          },
        };
      });
      return { orders, count: orders.length, cursor: null, hasMore: false };
    },
    async createCampaign(input: CreateCampaignInput = {}): Promise<CampaignActionResult> {
      // Mock 记录完整统一入参，测试可断言 launch 没有丢预算、出价、素材、定向或周期。
      (mockCampaignLaunchPayloads[platformCode] ??= []).push(structuredClone(input));
      const externalId = input.externalId?.trim() || `${platformCode}-campaign-created`;
      return {
        success: true,
        campaignId: externalId,
        externalId,
        status: 'scheduled',
      };
    },
    async pauseCampaign(externalCampaignId?: string): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: `${platformCode}-campaign-paused`,
        externalId: `${platformCode}-campaign-paused`,
        status: 'paused',
      };
    },
    async resumeCampaign(externalCampaignId?: string): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: `${platformCode}-campaign-running`,
        externalId: `${platformCode}-campaign-running`,
        status: 'running',
      };
    },
    async updateCampaignBudget(externalCampaignId: string, dailyBudget: number): Promise<CampaignActionResult> {
      return {
        success: true,
        campaignId: externalCampaignId,
        externalId: externalCampaignId,
        status: 'budget_updated:' + String(dailyBudget),
      };
    },
    async getCampaignStatus(externalCampaignId?: string): Promise<CampaignStatusResult> {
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

export function getMockCampaignLaunchPayloads(platformCode: string): CreateCampaignInput[] {
  return (mockCampaignLaunchPayloads[platformCode] ?? []).map((payload) => structuredClone(payload));
}

export function clearMockCampaignLaunchPayloads(platformCode?: string): void {
  if (platformCode) {
    delete mockCampaignLaunchPayloads[platformCode];
    return;
  }
  for (const key of Object.keys(mockCampaignLaunchPayloads)) delete mockCampaignLaunchPayloads[key];
}

export const mockPlatformAdapters: Record<string, PlatformAdapter> = {
  douyin: buildMockAdapter('douyin'),
  kuaishou: buildMockAdapter('kuaishou'),
};
