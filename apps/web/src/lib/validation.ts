import { z } from 'zod';

export const campaignDraftSchema = z.object({
  accountId: z.string().min(1, '请选择投放账户'),
  productId: z.string().min(1, '请选择商品'),
  videoId: z.string().min(1, '请选择视频素材'),
  dailyBudget: z.coerce.number().min(100, '日预算不能低于 100').max(1_000_000, '日预算过高'),
  start: z.string().min(1, '请选择开始日期'),
  end: z.string().min(1, '请选择结束日期'),
  targetRoi: z.coerce.number().min(0.1, '目标 ROI 必须大于 0').max(100, '目标 ROI 过高'),
}).refine((draft) => draft.end >= draft.start, {
  path: ['end'],
  message: '结束日期不能早于开始日期',
});

export const productSelectionSchema = z.object({
  selectedProductIds: z.array(z.string().min(1, '商品ID不能为空')).min(1, '至少选择一个商品'),
  activeProductId: z.string().min(1, '请选择当前商品'),
});

export type CampaignDraftInput = z.infer<typeof campaignDraftSchema>;
export type ProductSelectionInput = z.infer<typeof productSelectionSchema>;
