export type CampaignProduct = { id: string; name: string };
export type CampaignVideo = { id: string; title: string; productId: string };

export const campaignProducts: readonly CampaignProduct[] = [
  { id: 'p1', name: '花知晓小雏菊腮红' }, { id: 'p2', name: '珀莱雅双抗精华' },
  { id: 'p3', name: '蕉下防晒小黑伞' }, { id: 'p4', name: '三顿半超即溶咖啡' },
  { id: 'p5', name: '添可智能洗地机' }, { id: 'p6', name: '认养一头牛纯牛奶' },
];

export const campaignVideos: readonly CampaignVideo[] = [
  { id: 'v1', title: '黄皮腮红怎么选？这块真的显白', productId: 'p1' }, { id: 'v2', title: '通勤妆容五分钟搞定', productId: 'p1' },
  { id: 'v3', title: '防晒伞测评：真的能降温吗', productId: 'p3' }, { id: 'v4', title: '一杯咖啡的三种喝法', productId: 'p4' },
  { id: 'v5', title: '双抗精华空瓶分享', productId: 'p2' },
];
