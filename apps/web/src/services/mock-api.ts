import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  CampaignSummary,
  DashboardSnapshot,
  FissionAsset,
  FissionInput,
  FinanceReport,
  GenerationTask,
  GenerationTaskListInput,
  PlatformAsset,
  Product,
  ProductFilters,
  VideoFilters,
  VideoMaterial,
} from '../features/workspace/types';
import { top20Products } from '../features/products/product-data';
import { matchesCategoryPath } from '../features/products/catalog';

export interface MockRequestOptions {
  latencyMs?: number;
  fail?: boolean;
  empty?: boolean;
}

type Request<T> = T & MockRequestOptions;

export interface MockApi {
  products: { list(filters: Request<ProductFilters>): Promise<Product[]> };
  videos: { list(filters: Request<VideoFilters>): Promise<VideoMaterial[]> };
  content: { generate(input: Request<FissionInput>): Promise<FissionAsset[]> };
  campaigns: {
    save(input: Request<CampaignDraft>): Promise<Campaign>;
    launch(id: string, options?: MockRequestOptions): Promise<Campaign>;
    list(options?: MockRequestOptions): Promise<CampaignSummary[]>;
  };
  assets: { list(options?: MockRequestOptions): Promise<PlatformAsset[]> };
  generationTasks: { list(input?: GenerationTaskListInput): Promise<GenerationTask[]> };
  analytics: { get(input: Request<AnalyticsQuery>): Promise<AnalyticsReport> };
  finance: { get(options?: MockRequestOptions): Promise<FinanceReport> };
  dashboard: { get(options?: MockRequestOptions): Promise<DashboardSnapshot> };
}


const videos: readonly VideoMaterial[] = [
  { id: 'v1', productId: 'p1', title: '黄皮腮红怎么选？这块真的显白', creatorName: '小敏的美妆日记', platform: '抖音', views: 3800000, conversionRate: 8.9, durationSeconds: 42 },
  { id: 'v2', productId: 'p1', title: '通勤妆容五分钟搞定', creatorName: 'Luna老师', platform: '抖音', views: 2100000, conversionRate: 7.6, durationSeconds: 35 },
  { id: 'v3', productId: 'p3', title: '防晒伞测评：真的能降温吗', creatorName: '户外研究所', platform: '小红书', views: 1800000, conversionRate: 6.4, durationSeconds: 62 },
  { id: 'v4', productId: 'p4', title: '一杯咖啡的三种喝法', creatorName: '咖啡实验室', platform: '抖音', views: 960000, conversionRate: 5.9, durationSeconds: 48 },
  { id: 'v5', productId: 'p2', title: '双抗精华空瓶分享', creatorName: '护肤阿姨', platform: '快手', views: 760000, conversionRate: 5.2, durationSeconds: 55 },
];

const delay = (latencyMs = 0) => latencyMs > 0 ? new Promise<void>((resolve) => window.setTimeout(resolve, latencyMs)) : Promise.resolve();

async function respond<T>(options: MockRequestOptions | undefined, value: () => T): Promise<T> {
  await delay(options?.latencyMs);
  if (options?.fail) throw new Error('Mock API request failed');
  return value();
}

const emptyAnalyticsReport = (): AnalyticsReport => ({
  summary: { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0 },
  contentFunnel: [], trafficFunnel: [], roiTrend: [], channelContribution: [], suggestions: [],
});

const analyticsReport = (): AnalyticsReport => ({
  summary: { gmv: 4820000, orders: 28640, spend: 1260000, roi: 3.85, refundRate: 1.8 },
  contentFunnel: [
    { label: '选品池', value: 100, color: '#fe2c55' }, { label: '视频匹配', value: 64, color: '#ff8a00' },
    { label: '裂变生成', value: 38, color: '#2563eb' }, { label: '成交', value: 22, color: '#00b853' },
  ],
  trafficFunnel: [
    { label: '曝光', value: 100, color: '#fe2c55' }, { label: '点击', value: 64, color: '#ff8a00' },
    { label: '加购', value: 38, color: '#2563eb' }, { label: '成交', value: 22, color: '#00b853' },
  ],
  roiTrend: [{ label: 'ROI', color: '#fe2c55', points: [{ label: '05-01', value: 2.9 }, { label: '05-15', value: 3.3 }, { label: '05-30', value: 3.85 }] }],
  channelContribution: [
    { label: '抖音', value: 62, color: '#fe2c55' }, { label: '小红书', value: 21, color: '#ff8a00' },
    { label: '快手', value: 11, color: '#2563eb' }, { label: '视频号', value: 6, color: '#00b853' },
  ],
  suggestions: [
    { id: 's1', title: '增加国货护肤赛道预算', description: '25-30 岁女性 CTR 高出均值 42%，预计提升 GMV 15-20%。', severity: 'critical', applied: false },
    { id: 's2', title: '降低夜间低效时段出价', description: '凌晨 2-6 点转化率低于均值 38%，建议下调出价或暂停。', severity: 'warning', applied: false },
    { id: 's3', title: '补充“场景种草”素材', description: '场景种草素材占比仅 20%，提升后预计曝光提升 12%。', severity: 'info', applied: false },
  ],
});

export function createMockApi(): MockApi {
  const campaigns = new Map<string, Campaign>();
  let nextCampaignId = 1;

  return {
    products: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        return [...top20Products].filter((product) =>
          matchesCategoryPath(product, filters.categoryPath) &&
          (!keyword || product.name.toLocaleLowerCase().includes(keyword)) &&
          (!filters.priceRange || filters.priceRange === '全部GMV' || (filters.priceRange === '0-50K' ? product.gmv < 50000 : filters.priceRange === '50-200K' ? product.gmv >= 50000 && product.gmv < 200000 : filters.priceRange === '200-500K' ? product.gmv >= 200000 && product.gmv <= 500000 : product.gmv > 500000)),
        ).sort((left, right) => filters.leaderboard === 'settlement' ? (right.settlement ?? 0) - (left.settlement ?? 0) : filters.leaderboard === 'gmv' ? right.gmv - left.gmv : filters.leaderboard === 'sales' ? right.sales - left.sales : filters.leaderboard === 'growth' ? right.growth - left.growth : (right.score ?? right.gmv * right.conversionRate) - (left.score ?? left.gmv * left.conversionRate));
      }),
    },
    videos: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        const filtered = videos.filter((video) =>
          (!filters.platform || filters.platform === '全部平台' || video.platform === filters.platform) &&
          (!keyword || `${video.title} ${video.creatorName}`.toLocaleLowerCase().includes(keyword)) &&
          (!filters.creatorLevel || filters.creatorLevel === '全部达人' || (filters.creatorLevel === '头部达人' ? video.views >= 1000000 : filters.creatorLevel === '腰部达人' ? video.views >= 100000 && video.views < 1000000 : video.views < 100000)) &&
          (!filters.duration || filters.duration === '全部时长' || (filters.duration === '15秒以内' ? video.durationSeconds <= 15 : filters.duration === '15-30秒' ? video.durationSeconds > 15 && video.durationSeconds <= 30 : filters.duration === '30-60秒' ? video.durationSeconds > 30 && video.durationSeconds <= 60 : video.durationSeconds > 60)),
        );
        return [...filtered].sort((left, right) => filters.sort === 'views'
          ? right.views - left.views
          : filters.sort === 'conversion'
            ? right.conversionRate - left.conversionRate
            : right.conversionRate - left.conversionRate);
      }),
    },
    content: {
      generate: (input) => respond(input, () => {
        if (input.empty) return [];
        return Array.from({ length: Math.max(0, Math.min(20, input.count)) }, (_, index): FissionAsset => ({
          id: `fission-${input.productId}-${input.videoId}-${index + 1}`,
          productId: input.productId,
          videoId: input.videoId,
          version: 1,
          title: `裂变视频 ${index + 1}`,
        }));
      }),
    },
    campaigns: {
      save: (input) => respond(input, () => {
        const campaign: Campaign = {
          id: `campaign-${nextCampaignId++}`,
          accountId: input.accountId,
          productId: input.productId,
          videoId: input.videoId,
          dailyBudget: input.dailyBudget,
          start: input.start,
          end: input.end,
          targetRoi: input.targetRoi,
          status: 'draft',
          spend: 0,
          views: 0,
          conversion: 0,
          roi: 0,
        };
        campaigns.set(campaign.id, campaign);
        return campaign;
      }),
      launch: (id, options) => respond(options, () => {
        const campaign = campaigns.get(id);
        if (!campaign) throw new Error(`Mock campaign not found: ${id}`);
        const launched: Campaign = { ...campaign, status: 'running', spend: Math.round(campaign.dailyBudget * 0.18), views: 286000, conversion: 2.8, roi: 3.2 };
        campaigns.set(id, launched);
        return launched;
      }),
      list: (options) => respond(options, () => [...campaigns.values()].map((item) => ({
        id: item.id,
        productId: item.productId,
        videoId: item.videoId,
        status: item.status,
        budget: item.dailyBudget,
      }))),
    },
    assets: {
      list: (options) => respond(options, () => []),
    },
    generationTasks: {
      list: (input) => respond(input, () => input?.empty ? [] : []),
    },
    analytics: {
      get: (input) => respond(input, () => input.empty ? emptyAnalyticsReport() : analyticsReport()),
    },
    dashboard: {
      get: (options) => respond(options, () => ({
        gmv: 4820000,
        orders: 28640,
        spend: 1260000,
        roi: 3.85,
        refundRate: 1.8,
        productCount: 128,
        activeCampaignCount: 3,
        pendingMaterialCount: 5,
      })),
    },
    finance: {
      get: (options) => respond(options, () => ({
        summary: { budget: 2400000, spend: 1260000, gmv: 4820000, roi: 3.85 },
        items: [...campaigns.values()].map((item) => ({
          id: item.id,
          name: item.productId,
          budget: item.dailyBudget,
          spend: item.spend,
          gmv: Math.round(item.spend * (item.roi || 3.2)),
          roi: item.roi || 3.2,
          status: item.status,
        })),
      })),
    },
  };
}

export const mockApi = createMockApi();