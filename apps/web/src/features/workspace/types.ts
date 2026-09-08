import type { AsyncTaskStatus, WorkflowStep } from '@longdao/contracts';

export type { WorkflowStep } from '@longdao/contracts';

export interface ProductFilters {
  categoryPath: string[];
  leaderboard: string;
  period: string;
  keyword: string;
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
}

export interface VideoFilters {
  keyword: string;
  platform: string;
  sort: 'rank' | 'views' | 'conversion';
  favoriteOnly: boolean;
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
