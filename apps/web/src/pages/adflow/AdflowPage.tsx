import { useCallback, useMemo, useState } from 'react';
import { apiMode } from '../../services/api-client';
import { campaignProducts, campaignVideos, type CampaignProduct, type CampaignVideo } from '../../features/campaigns/campaign-context';
import type { PersistedWorkflow } from '../../app/types';
import { AdflowBudget } from './AdflowBudget';
import { AdflowAudience } from './AdflowAudience';
import { AdflowCampaignTable } from './AdflowCampaignTable';
import { AdflowForm } from './AdflowForm';
import { AdflowRules } from './AdflowRules';
import { apiClient } from '../../services/api-client';

export type CampaignStatus = '草稿' | '待投放' | '投放中' | '放量投放' | 'ROI异常' | '已暂停' | '已结束';

export type AdflowCampaign = {
  id: string;
  name: string;
  video: string;
  budget: number;
  spend: number;
  views: number;
  conversion: number;
  roi: number;
  status: CampaignStatus;
  stopLoss: boolean;
  autoScale: boolean;
  productId?: string;
  videoId?: string;
  targetRoi?: number;
  startDate?: string;
  endDate?: string;
};

export type AdflowState = {
  selectedProductIds: string[];
  selectedVideoIds: string[];
  currentStep: 'product' | 'video' | 'fission' | 'adflow' | 'analysis';
  approved: boolean;
  count: number;
  campaigns: AdflowCampaign[];
};

type Props = {
  state: PersistedWorkflow;
  patch: (next: Partial<PersistedWorkflow>) => void;
  notify: (message: string) => void;
};

const accountId = 'account-demo';
const offsetDays = 86400000;

function campaignProductFor(id: string): CampaignProduct {
  return campaignProducts.find((item) => item.id === id) ?? { id, name: '已选商品' };
}

function campaignVideoFor(id: string): CampaignVideo {
  return campaignVideos.find((item) => item.id === id) ?? { id, title: '已选素材', productId: 'p1' };
}

export function AdflowPage({ state, patch, notify }: Props) {
  const [budget, setBudget] = useState(12000);
  const [target, setTarget] = useState(2.5);
  const [startDate, setStartDate] = useState(new Date(Date.now() + offsetDays).toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(new Date(Date.now() + offsetDays * 8).toISOString().slice(0, 10));
  const [product, setProduct] = useState(state.selectedProductIds[0] ?? 'p1');
  const [video, setVideo] = useState(state.selectedVideoIds[0] ?? 'v1');
  const [stopLoss, setStopLoss] = useState(true);
  const [autoScale, setAutoScale] = useState(false);
  const [saving, setSaving] = useState(false);

  const selectableProducts = useMemo<ReadonlyArray<CampaignProduct>>(() => {
    if (!state.selectedProductIds.length) return [...campaignProducts];
    return state.selectedProductIds.map(campaignProductFor);
  }, [state.selectedProductIds]);

  const selectableVideos = useMemo<ReadonlyArray<CampaignVideo>>(() => {
    if (!state.selectedVideoIds.length) return [...campaignVideos];
    return state.selectedVideoIds.map(campaignVideoFor);
  }, [state.selectedVideoIds]);

  const activeProduct = campaignProductFor(product);
  const activeVideo = campaignVideoFor(video);

  const buildCampaign = (productId = product, videoId = video, draftId?: string): AdflowCampaign => {
    const p = campaignProductFor(productId);
    const v = campaignVideoFor(videoId);
    return {
      id: draftId ?? ('campaign-' + productId),
      name: p.name + ' · 智能增长计划',
      video: v.title,
      budget,
      spend: 0,
      views: 0,
      conversion: 0,
      roi: 0,
      status: '草稿',
      stopLoss,
      autoScale,
      productId,
      videoId,
      targetRoi: target,
      startDate,
      endDate,
    };
  };

  const saveDraft = useCallback(async () => {
    if (budget < 100) { notify('日预算不能低于 100 元'); return; }
    if (target <= 0) { notify('目标 ROI 必须大于 0'); return; }
    if (new Date(startDate) > new Date(endDate)) { notify('投放开始日期不能晚于结束日期'); return; }
    if (campaignVideoFor(video).productId !== product) { notify('视频素材必须与投放商品一致'); return; }
    setSaving(true);
    try {
      if (apiMode === 'server') {
        const saved = await apiClient.campaigns.save({
          accountId,
          productId: product,
          videoId: video,
          dailyBudget: budget,
          start: startDate,
          end: endDate,
          targetRoi: target,
        });
        const record: AdflowCampaign = {
          id: saved.id,
          name: activeProduct.name + ' · 智能增长计划',
          video: activeVideo.title,
          budget: saved.dailyBudget,
          spend: saved.spend,
          views: saved.views,
          conversion: saved.conversion,
          roi: saved.roi,
          status: '草稿',
          stopLoss,
          autoScale,
          productId: product,
          videoId: video,
          targetRoi: target,
          startDate,
          endDate,
        };
        patch({ campaigns: [...state.campaigns.filter((c) => c.id !== record.id), record] });
        notify('草稿已保存到服务端');
      } else {
        const record = buildCampaign();
        const next = [...state.campaigns.filter((c) => c.id !== record.id), { ...record, stopLoss, autoScale }];
        patch({ campaigns: next });
        notify('草稿已保存');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  }, [activeProduct.name, activeVideo.title, budget, buildCampaign, notify, patch, product, startDate, endDate, state.campaigns, target, video, stopLoss, autoScale]);

  const editCampaign = useCallback((id: string) => {
    const campaign = state.campaigns.find((c) => c.id === id);
    if (!campaign || campaign.status !== '草稿') return;
    if (campaign.productId) setProduct(campaign.productId);
    if (campaign.videoId) setVideo(campaign.videoId);
    if (campaign.targetRoi) setTarget(campaign.targetRoi);
    if (campaign.startDate) setStartDate(campaign.startDate);
    if (campaign.endDate) setEndDate(campaign.endDate);
    setBudget(campaign.budget);
    setStopLoss(campaign.stopLoss);
    setAutoScale(campaign.autoScale);
    notify('草稿已回填到编辑区');
  }, [notify, state.campaigns]);

  const launchCampaign = useCallback(async (id: string) => {
    const campaign = state.campaigns.find((c) => c.id === id);
    try {
      if (apiMode === 'server') {
        const launched = await apiClient.campaigns.launch(id);
        const updated = state.campaigns.map((c) => c.id === id ? { ...c, status: '投放中' as const, budget: launched.dailyBudget, spend: launched.spend, views: launched.views, conversion: launched.conversion, roi: launched.roi } : c);
        patch({ campaigns: updated });
        notify('计划已投放');
      } else {
        const lowRoi = campaign?.stopLoss ? 0.62 : 3.2;
        const next = state.campaigns.map((c) => c.id === id ? { ...c, status: (campaign?.stopLoss ? 'ROI异常' : '投放中') as AdflowCampaign['status'], spend: Math.round(c.budget * 0.18), views: 170000, conversion: 2.8, roi: lowRoi } : c);
        patch({ campaigns: next });
        notify(campaign?.stopLoss ? 'ROI 低于阈值，计划已自动止损暂停' : '投放任务已下发');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '投放失败，请稍后重试');
    }
  }, [notify, patch, state.campaigns]);

  const togglePause = useCallback((id: string) => {
    patch({
      campaigns: state.campaigns.map((c) => c.id === id
        ? { ...c, status: (c.status === '投放中' || c.status === '放量投放') ? '已暂停' : '投放中' }
        : c),
    });
  }, [patch, state.campaigns]);

  const toggleRule = useCallback((id: string, key: 'stopLoss' | 'autoScale') => {
    patch({
      campaigns: state.campaigns.map((c) => c.id === id ? { ...c, [key]: !c[key] } : c),
    });
  }, [patch, state.campaigns]);

  return <>
    <div className="page-header"><div><span className="eyebrow">04 · 投流计划</span><h2>智能投放计划</h2><p>基于爆款商品和裂变素材，一键生成可落地的投流计划</p></div><span className="status green">账户余额充足</span></div>
    <div className="form-grid three-col">
      <AdflowForm
        budget={budget}
        target={target}
        startDate={startDate}
        endDate={endDate}
        products={selectableProducts}
        videos={selectableVideos}
        product={product}
        video={video}
        setBudget={setBudget}
        setTarget={setTarget}
        setStartDate={setStartDate}
        setEndDate={setEndDate}
        setProduct={setProduct}
        setVideo={setVideo}
        onCancel={() => { setBudget(12000); setTarget(2.5); }}
        onSave={saveDraft}
      />
      <AdflowAudience />
      <AdflowBudget budget={budget} onSave={() => notify('预算分配已保存')} />
    </div>
    <AdflowRules stopLoss={stopLoss} autoScale={autoScale} setStopLoss={setStopLoss} setAutoScale={setAutoScale} />
    <AdflowCampaignTable
      campaigns={state.campaigns}
      onLaunch={launchCampaign}
      onToggle={togglePause}
      onToggleRule={toggleRule}
      onEdit={editCampaign}
    />
    {saving && <div className="status blue">正在保存…</div>}
  </>;
}
