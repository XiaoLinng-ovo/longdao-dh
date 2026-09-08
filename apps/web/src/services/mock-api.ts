import type {
  AnalyticsQuery,
  AnalyticsReport,
  Campaign,
  CampaignDraft,
  FissionAsset,
  FissionInput,
  Product,
  ProductFilters,
  VideoFilters,
  VideoMaterial,
} from '../features/workspace/types';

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
  };
  analytics: { get(input: Request<AnalyticsQuery>): Promise<AnalyticsReport> };
}

const products: readonly Product[] = [
  { id: 'p1', name: '花知晓小雏菊腮红', category: '美妆', subcategory: '彩妆', leafCategory: '腮红', gmv: 486000, growth: 38.4, conversionRate: 7.8, sales: 12600 },
  { id: 'p2', name: '珀莱雅双抗精华', category: '美妆', subcategory: '护肤', leafCategory: '精华', gmv: 398000, growth: 26.8, conversionRate: 6.9, sales: 8200 },
  { id: 'p3', name: '蕉下防晒小黑伞', category: '服饰', subcategory: '配件', leafCategory: '防晒伞', gmv: 356000, growth: 52.1, conversionRate: 5.6, sales: 9700 },
  { id: 'p4', name: '三顿半超即溶咖啡', category: '食品', subcategory: '饮品', leafCategory: '咖啡', gmv: 292000, growth: 18.6, conversionRate: 8.2, sales: 15200 },
  { id: 'p5', name: '添可智能洗地机', category: '家居', subcategory: '清洁', leafCategory: '洗地机', gmv: 248000, growth: 14.3, conversionRate: 4.8, sales: 2100 },
  { id: 'p6', name: '认养一头牛纯牛奶', category: '食品', subcategory: '乳品', leafCategory: '牛奶', gmv: 186000, growth: 22.7, conversionRate: 6.1, sales: 11800 },
];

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
  suggestions: [{ id: 's1', title: '增加国货护肤赛道预算', description: '25-30 岁女性 CTR 高出均值 42%。', severity: 'critical', applied: false }],
});

export function createMockApi(): MockApi {
  const campaigns = new Map<string, Campaign>();
  let nextCampaignId = 1;

  return {
    products: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const category = filters.categoryPath.at(-1);
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        return products.filter((product) =>
          (!category || [product.category, product.subcategory, product.leafCategory].includes(category)) &&
          (!keyword || product.name.toLocaleLowerCase().includes(keyword)),
        );
      }),
    },
    videos: {
      list: (filters) => respond(filters, () => {
        if (filters.empty) return [];
        const keyword = filters.keyword.trim().toLocaleLowerCase();
        const filtered = videos.filter((video) =>
          (!filters.platform || filters.platform === '全部平台' || video.platform === filters.platform) &&
          (!keyword || `${video.title} ${video.creatorName}`.toLocaleLowerCase().includes(keyword)),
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
    },
    analytics: {
      get: (input) => respond(input, () => input.empty ? emptyAnalyticsReport() : analyticsReport()),
    },
  };
}

export const mockApi = createMockApi();
