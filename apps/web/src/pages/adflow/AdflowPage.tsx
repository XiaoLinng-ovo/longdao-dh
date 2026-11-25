import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiMode } from '../../services/api-client';
import { campaignProducts, campaignVideos, type CampaignProduct, type CampaignVideo } from '../../features/campaigns/campaign-context';
import type { PersistedWorkflow } from '../../app/types';
import type { AdflowIntelligence, CampaignSummary } from '../../features/workspace/types';
import { AdflowBudget } from './AdflowBudget';
import { AdflowAudience } from './AdflowAudience';
import { AdflowCampaignTable } from './AdflowCampaignTable';
import { AdflowForm } from './AdflowForm';
import { AdflowRules, defaultRuleThresholds, ruleThresholdsFromRules, rulesFromThresholds, type CampaignRuleThresholds } from './AdflowRules';
import { apiClient } from '../../services/api-client';

export type CampaignStatus = '草稿' | '待审核' | '待投放' | '投放中' | '放量投放' | 'ROI异常' | '已暂停' | '已结束';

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
  rules?: import('../../features/workspace/types').CampaignRules | null;
  productId?: string;
  videoId?: string;
  targetRoi?: number;
  syncStatus?: string | null;
  startDate?: string;
  endDate?: string;
  ruleDecision?: import('../../features/workspace/types').CampaignRuleDecision | null;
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
  startAction?: (title: string, detail?: string) => void;
  finishAction?: () => void;
};

const offsetDays = 86400000;


function campaignStatusFor(summary: { status?: string; budget?: number } | null | undefined): AdflowCampaign['status'] {
  const status = summary?.status ?? 'draft';
  return status === 'active' || status === 'running' ? '投放中'
    : status === 'paused' ? '已暂停'
    : status === 'completed' || status === 'ended' ? '已结束'
    : status === 'pending_review' ? '待审核'
    : status === 'approved' || status === 'ready' ? '待投放'
    : status === 'failed' || status === 'roi_alert' ? 'ROI异常'
    : '草稿';
}function campaignProductFor(id: string): CampaignProduct {
  return campaignProducts.find((item) => item.id === id) ?? { id, name: '已选商品' };
}

function campaignVideoFor(id: string): CampaignVideo {
  return campaignVideos.find((item) => item.id === id) ?? { id, title: '已选素材', productId: 'p1' };
}

export function AdflowPage({ state, patch, notify, startAction, finishAction }: Props) {
  const [budget, setBudget] = useState(12000);
  const [target, setTarget] = useState(2.5);
  const [startDate, setStartDate] = useState(new Date(Date.now() + offsetDays).toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(new Date(Date.now() + offsetDays * 8).toISOString().slice(0, 10));
  const [product, setProduct] = useState(state.selectedProductIds[0] ?? (apiMode === 'server' ? '' : 'p1'));
  const [video, setVideo] = useState(state.selectedVideoIds[0] ?? (apiMode === 'server' ? '' : 'v1'));
  const [stopLoss, setStopLoss] = useState(true);
  const [autoScale, setAutoScale] = useState(false);
  const [thresholds, setThresholdState] = useState<CampaignRuleThresholds>(defaultRuleThresholds);
  const [saving, setSaving] = useState(false);
  const [syncingCampaignId, setSyncingCampaignId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<import('../../features/workspace/types').AdAccount[]>([]);
  const [availableProducts, setAvailableProducts] = useState<CampaignProduct[]>([]);
  const [availableVideos, setAvailableVideos] = useState<CampaignVideo[]>([]);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [candidateLoaded, setCandidateLoaded] = useState(false);
  const [candidateError, setCandidateError] = useFailureState('投放操作', true);
  const [campaignError, setCampaignError] = useFailureState('投放操作', true);
  const [campaignLoaded, setCampaignLoaded] = useState(apiMode !== 'server');
  const [accountId, setAccountId] = useState('');
  const [intelligence, setIntelligence] = useState<AdflowIntelligence | null>(null);
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);

  const setThresholds = useCallback((next: Partial<CampaignRuleThresholds>) => {
    setThresholdState((current) => ({ ...current, ...next }));
  }, []);

  const mapCampaignSummaries = useCallback((summaryList: CampaignSummary[]) => summaryList.map((summary) => ({
    id: summary.id,
    name: summary.name || campaignProductFor(summary.productId).name + ' · 智能增长计划',
    video: summary.videoId ? campaignVideoFor(summary.videoId).title : '已选素材',
    budget: summary.budget,
    spend: summary.spend ?? 0,
    views: summary.views ?? 0,
    conversion: summary.conversion ?? summary.clicks ?? 0,
    roi: summary.roi ?? 0,
    targetRoi: summary.targetRoi,
    startDate: summary.startAt ? summary.startAt.slice(0, 10) : undefined,
    endDate: summary.endAt ? summary.endAt.slice(0, 10) : undefined,
    status: campaignStatusFor(summary),
    stopLoss: summary.rules?.stopLoss ?? true,
    autoScale: summary.rules?.autoScale ?? false,
    rules: summary.rules ?? null,
    productId: summary.productId,
    videoId: summary.videoId || undefined,
    syncStatus: summary.syncStatus,
    ruleDecision: summary.ruleDecision ?? null,
  })), []);

  const refreshCampaigns = useCallback(async () => {
    const summaryList = await apiClient.campaigns.list();
    patch({ campaigns: mapCampaignSummaries(summaryList) });
    setCampaignError('');
    setCampaignLoaded(true);
  }, [mapCampaignSummaries, patch]);


  useEffect(() => {
    let cancelled = false;

    if (apiMode === 'server') {
      setCandidateLoading(true);
      setCandidateLoaded(false);
      setCandidateError('');
      void apiClient.adAccounts.list({ page: 1, pageSize: 50, status: 'active' })
        .then((page) => {
          if (cancelled) return;
          const list = Array.isArray(page) ? page : page.items ?? [];
          setAccounts(list);
          setAccountId((current) => current || list[0]?.id || '');
        })
        .catch(() => {
          if (!cancelled) { setAccounts([]); setCandidateError('广告账户加载失败，请刷新重试'); }
        });


      void (apiClient.videos.list as unknown as (filters: any) => Promise<Array<{ id: string; title: string; productId: string }>>)({
        keyword: '',
        platform: '全部平台',
        sort: 'rank',
        favoriteOnly: false,
        pageSize: 100,
      }).then((serverVideos) => {
        if (cancelled) return;
        const nextVideos = serverVideos.map((item) => ({ id: item.id, title: item.title, productId: item.productId }));
        setAvailableVideos(nextVideos);
        setVideo((current) => {
          if (nextVideos.some((item) => item.id === current)) return current;
          return nextVideos.find((item) => state.selectedVideoIds.includes(item.id))?.id ?? nextVideos[0]?.id ?? '';
        });
      }).catch(() => {
          if (!cancelled) { setAvailableVideos([]); setCandidateError('可用素材加载失败，请刷新重试'); }
      }).finally(() => {
        if (cancelled) return;
        setCandidateLoaded(true);
        setCandidateLoading(false);
      });

      void (apiClient.products.list as unknown as (filters: any) => Promise<Array<{ id: string; name: string }>>)({
        categoryPath: [],
        leaderboard: 'rank',
        period: '全部周期',
        keyword: '',
        priceRange: '全部GMV',
        pageSize: 100,
      }).then((serverProducts) => {
        if (cancelled) return;
        const nextProducts = serverProducts.map((item) => ({ id: item.id, name: item.name }));
        setAvailableProducts(nextProducts);
        setProduct((current) => {
          if (nextProducts.some((item) => item.id === current)) return current;
          return nextProducts.find((item) => state.selectedProductIds.includes(item.id))?.id ?? nextProducts[0]?.id ?? '';
        });
      }).catch(() => {
        if (!cancelled) { setAvailableProducts([]); setCandidateError('投放商品加载失败，请刷新重试'); }
      });

      void refreshCampaigns().catch(() => {
          if (!cancelled) setCampaignError('投流计划加载失败，本地缓存不作为可操作的服务端计划');
        });

    }

    return () => { cancelled = true; };
  }, [refreshCampaigns]);

  useEffect(() => {
    let cancelled = false;
    if (!product || !video || (apiMode === 'server' && (candidateError || !availableVideos.some((item) => item.id === video && item.productId === product) || !availableProducts.some((item) => item.id === product)))) {
      setIntelligence(null);
      setIntelligenceLoading(false);
      return () => { cancelled = true; };
    }
    setIntelligenceLoading(true);
    void apiClient.campaigns.intelligence({ productId: product, videoId: video, budget })
      .then((next) => {
        if (cancelled) return;
        setIntelligence(next);
      })
      .catch(() => {
        if (!cancelled) setIntelligence(null);
      })
      .finally(() => {
        if (!cancelled) setIntelligenceLoading(false);
      });
    return () => { cancelled = true; };
  }, [budget, product, video, candidateError, availableProducts, availableVideos]);

  useEffect(() => {
    if (apiMode !== 'server') return;
    const matched = availableVideos.find((item) => item.id === video);
    if (matched && availableProducts.some((item) => item.id === matched.productId)) setProduct(matched.productId);
  }, [video, availableVideos, availableProducts]);

  const selectableProducts = useMemo<ReadonlyArray<CampaignProduct>>(() => {
    if (apiMode === 'server') return availableProducts;
    if (availableProducts.length) return availableProducts;
    if (!state.selectedProductIds.length) return [...campaignProducts];
    return state.selectedProductIds.map(campaignProductFor);
  }, [availableProducts, state.selectedProductIds]);

  const selectableVideos = useMemo<ReadonlyArray<CampaignVideo>>(() => {
    if (apiMode === 'server') {
      return availableVideos;
    }
    if (availableVideos.length) return availableVideos;
    if (!state.selectedVideoIds.length) return [...campaignVideos];
    return state.selectedVideoIds.map(campaignVideoFor);
  }, [availableVideos, state.selectedVideoIds]);

  const activeProduct = selectableProducts.find((item) => item.id === product) ?? campaignProductFor(product);
  const activeVideo = selectableVideos.find((item) => item.id === video) ?? campaignVideoFor(video);

  const buildCampaign = (productId = product, videoId = video, draftId?: string): AdflowCampaign => {
    const p = selectableProducts.find((item) => item.id === productId) ?? campaignProductFor(productId);
    const v = selectableVideos.find((item) => item.id === videoId) ?? campaignVideoFor(videoId);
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
    if (saving) return;
    if (apiMode === 'server' && (candidateLoading || !candidateLoaded || candidateError || !availableProducts.some((item) => item.id === product) || !availableVideos.some((item) => item.id === video))) { notify(candidateError || '请先选择服务端商品和审核通过的视频素材'); return; }
    if (apiMode === 'server' && !accountId) { notify('请先在广告账户中创建并选择可用账户'); return; }
    if (budget < 100) { notify('日预算不能低于 100 元'); return; }
    if (target <= 0) { notify('目标 ROI 必须大于 0'); return; }
    if (new Date(startDate) > new Date(endDate)) { notify('投放开始日期不能晚于结束日期'); return; }
    if (activeVideo.productId !== product) { notify('视频素材必须与投放商品一致'); return; }
    setSaving(true);
    startAction?.(editingCampaignId ? '正在更新投流计划' : '正在保存投流计划', '正在校验投放配置并保存计划…');
    try {
      if (apiMode === 'server') {
        const input = {
          accountId,
          productId: product,
          videoId: video,
          dailyBudget: budget,
          start: startDate,
          end: endDate,
          targetRoi: target,
          rules: {
            ...rulesFromThresholds(stopLoss, autoScale, thresholds),
          },
        };
        const saved = editingCampaignId ? await apiClient.campaigns.update(editingCampaignId, input) : await apiClient.campaigns.save(input);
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
          rules: rulesFromThresholds(stopLoss, autoScale, thresholds),
          productId: product,
          videoId: video,
          targetRoi: target,
          startDate,
          endDate,
        };
        patch({ campaigns: [...state.campaigns.filter((c) => c.id !== record.id), record] });
        setEditingCampaignId(record.id);
        void refreshCampaigns();
        notify(editingCampaignId ? '草稿已更新到服务端' : '草稿已保存到服务端');
      } else {
        const record = buildCampaign();
        const next = [...state.campaigns.filter((c) => c.id !== record.id), { ...record, stopLoss, autoScale, rules: rulesFromThresholds(stopLoss, autoScale, thresholds) }];
        patch({ campaigns: next });
        notify('草稿已保存');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败，请稍后重试');
    } finally {
      setSaving(false);
      finishAction?.();
    }
  }, [saving, candidateLoading, candidateLoaded, candidateError, availableProducts, availableVideos, activeProduct.name, activeVideo.title, accountId, budget, buildCampaign, editingCampaignId, finishAction, notify, patch, product, startAction, startDate, endDate, state.campaigns, target, video, stopLoss, autoScale, thresholds]);

  const editCampaign = useCallback((id: string) => {
    const campaign = state.campaigns.find((c) => c.id === id);
    if (!campaign || campaign.status !== '草稿') return;
    setEditingCampaignId(campaign.id);
    if (campaign.productId) setProduct(campaign.productId);
    if (campaign.videoId) setVideo(campaign.videoId);
    if (campaign.targetRoi) setTarget(campaign.targetRoi);
    if (campaign.startDate) setStartDate(campaign.startDate);
    if (campaign.endDate) setEndDate(campaign.endDate);
    setBudget(campaign.budget);
    setStopLoss(campaign.stopLoss);
    setAutoScale(campaign.autoScale);
    setThresholdState(ruleThresholdsFromRules(campaign.rules));
    notify('草稿已回填到编辑区');
  }, [notify, state.campaigns]);

  const cancelEdit = useCallback(() => {
    if (editingCampaignId) {
      setEditingCampaignId(null);
      setProduct(state.selectedProductIds[0] ?? 'p1');
      setVideo(state.selectedVideoIds[0] ?? 'v1');
      setBudget(12000);
      setTarget(2.5);
      setStartDate(new Date(Date.now() + offsetDays).toISOString().slice(0, 10));
      setEndDate(new Date(Date.now() + offsetDays * 8).toISOString().slice(0, 10));
      setStopLoss(true);
      setAutoScale(false);
      notify('已退出编辑，可创建新草稿');
    } else {
      setBudget(12000);
      setTarget(2.5);
    }
  }, [editingCampaignId, notify, state.selectedProductIds, state.selectedVideoIds]);

  const submitCampaign = useCallback(async (id: string) => {
    if (apiMode !== 'server') {
      notify('Mock 模式可直接投流，无需提交审核');
      return;
    }
    startAction?.('正在提交投流计划审核', '正在提交计划并同步审核状态…');
    try {
      const submitted = await apiClient.campaigns.submit(id);
      const updated = state.campaigns.map((c) => c.id === id ? { ...c, status: campaignStatusFor({ status: submitted.status, budget: submitted.dailyBudget }) } : c);
      patch({ campaigns: updated });
      void refreshCampaigns();
      notify('计划已提交审核，请到审核中心通过后再投放');
    } catch (error) {
      notify(error instanceof Error ? error.message : '提交审核失败，请稍后重试');
    } finally {
      finishAction?.();
    }
  }, [apiMode, finishAction, notify, patch, refreshCampaigns, startAction, state.campaigns]);

  const withdrawCampaign = useCallback(async (id: string) => {
    if (apiMode !== 'server') {
      notify('Mock 模式可直接投流，无需撤回审核');
      return;
    }
    try {
      const withdrawn = await apiClient.campaigns.withdraw(id);
      const updated = state.campaigns.map((c) => c.id === id ? { ...c, status: campaignStatusFor({ status: withdrawn.status, budget: withdrawn.dailyBudget }) } : c);
      patch({ campaigns: updated });
      void refreshCampaigns();
      notify('计划已撤回审核，可重新编辑草稿');
    } catch (error) {
      notify(error instanceof Error ? error.message : '撤回审核失败，请稍后重试');
    }
  }, [apiMode, notify, patch, refreshCampaigns, state.campaigns]);

  const launchCampaign = useCallback(async (id: string) => {
    const campaign = state.campaigns.find((c) => c.id === id);
    startAction?.('正在启动投流计划', '正在下发投放任务并同步计划状态…');
    try {
      if (apiMode === 'server') {
        const launched = await apiClient.campaigns.launch(id);
        const updated = state.campaigns.map((c) => c.id === id ? { ...c, status: '投放中' as const, budget: launched.dailyBudget, spend: launched.spend, views: launched.views, conversion: launched.conversion, roi: launched.roi } : c);
        patch({ campaigns: updated });
        void refreshCampaigns();
        notify('计划已投放');
      } else {
        const lowRoi = campaign?.stopLoss ? 0.62 : 3.2;
        const next = state.campaigns.map((c) => c.id === id ? { ...c, status: (campaign?.stopLoss ? 'ROI异常' : '投放中') as AdflowCampaign['status'], spend: Math.round(c.budget * 0.18), views: 170000, conversion: 2.8, roi: lowRoi } : c);
        patch({ campaigns: next });
        notify(campaign?.stopLoss ? 'ROI 低于阈值，计划已自动止损暂停' : '投放任务已下发');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '投放失败，请稍后重试');
    } finally {
      finishAction?.();
    }
  }, [finishAction, notify, patch, startAction, state.campaigns]);

  const togglePause = useCallback(async (id: string) => {
    const campaign = state.campaigns.find((c) => c.id === id);
    const isPausing = campaign && (campaign.status === '投放中' || campaign.status === '放量投放');
    startAction?.(isPausing ? '正在暂停投流计划' : '正在恢复投流计划', '正在同步计划状态…');
    const nextStatus: AdflowCampaign['status'] = campaign && (campaign.status === '投放中' || campaign.status === '放量投放') ? '已暂停' : '投放中';
    try {
      if (apiMode === 'server') {
        const updatedCampaign = isPausing ? await apiClient.campaigns.pause(id) : await apiClient.campaigns.resume(id);
        const updated = state.campaigns.map((c) => c.id === id ? { ...c, status: nextStatus, spend: updatedCampaign.spend, views: updatedCampaign.views, conversion: updatedCampaign.conversion, roi: updatedCampaign.roi } : c);
        patch({ campaigns: updated });
        void refreshCampaigns();
        notify(isPausing ? '计划已暂停' : '计划已恢复');
        return;
      }
      patch({
        campaigns: state.campaigns.map((c) => c.id === id ? { ...c, status: nextStatus } : c),
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : '状态切换失败，请稍后重试');
    } finally {
      finishAction?.();
    }
  }, [finishAction, notify, patch, startAction, state.campaigns]);

  const syncCampaign = useCallback(async (id: string) => {
    if (syncingCampaignId) return;
    setSyncingCampaignId(id);
    startAction?.('正在同步投流数据', '正在拉取最新消耗、曝光与转化数据…');
    try {
      await apiClient.campaigns.sync(id);
      if (apiMode === 'server') {
        await refreshCampaigns();
      } else {
        const campaign = state.campaigns.find((item) => item.id === id);
        if (campaign) patch({ campaigns: state.campaigns.map((item) => item.id === id ? { ...item, status: '投放中' as const, spend: Math.round(campaign.budget * 0.22), views: 331000, conversion: 3.1, roi: Number((campaign.targetRoi || 2.5) * 0.92).toFixed(2) as unknown as number } : item) });
      }
      notify('计划数据已同步');
    } catch (error) {
      notify(error instanceof Error ? error.message : '同步失败，请稍后重试');
    } finally {
      setSyncingCampaignId(null);
      finishAction?.();
    }
  }, [apiClient, apiMode, finishAction, notify, patch, refreshCampaigns, startAction, state.campaigns, syncingCampaignId]);

  const toggleRule = useCallback(async (id: string, key: 'stopLoss' | 'autoScale') => {
    const campaign = state.campaigns.find((c) => c.id === id);
    if (!campaign) return;
    const nextValue = !campaign[key];
    patch({
      campaigns: state.campaigns.map((c) => c.id === id ? { ...c, [key]: nextValue } : c),
    });
    if (apiMode === 'server') {
      try {
        await apiClient.campaigns.updateRules(id, { [key]: nextValue });
        void refreshCampaigns();
        notify(key === 'stopLoss' ? (nextValue ? '已开启自动止损规则' : '已关闭自动止损规则') : (nextValue ? '已开启自动放量规则' : '已关闭自动放量规则'));
      } catch (error) {
        patch({
          campaigns: state.campaigns.map((c) => c.id === id ? { ...c, [key]: campaign[key] } : c),
        });
        notify(error instanceof Error ? error.message : '规则保存失败，请稍后重试');
      }
    } else {
      notify(key === 'stopLoss' ? (nextValue ? '已开启自动止损规则' : '已关闭自动止损规则') : (nextValue ? '已开启自动放量规则' : '已关闭自动放量规则'));
    }
  }, [apiMode, notify, patch, refreshCampaigns, state.campaigns]);

  const serverCandidateEmpty = apiMode === 'server' && candidateLoaded && !candidateLoading && selectableVideos.length === 0;

  return <>
    <div className="page-header"><div><span className="eyebrow">投流计划</span><h2>智能投放计划</h2></div><span className="status">{apiMode === 'server' ? '账户余额未查询' : '演示模式'}</span></div>
    {candidateError ? <div className="status amber" role="alert">{candidateError}</div> : null}
    {campaignError ? <div className="status amber" role="alert">{campaignError}</div> : null}
    {serverCandidateEmpty ? <div className="status amber" role="status">暂无可用视频素材</div> : null}
    {apiMode === 'server' && candidateLoading ? <OperationProgress title="正在加载可投放商品与可用素材..." /> : null}
    <div className="adflow-layout">
      <div className="adflow-top-grid">
        <AdflowForm
          budget={budget}
          target={target}
          startDate={startDate}
          endDate={endDate}
          products={selectableProducts}
          videos={selectableVideos}
          accounts={accounts}
          accountId={accountId}
          setAccountId={setAccountId}
          product={product}
          video={video}
          setBudget={setBudget}
          setTarget={setTarget}
          setStartDate={setStartDate}
          setEndDate={setEndDate}
          setProduct={setProduct}
          setVideo={setVideo}
          editing={Boolean(editingCampaignId)}
          onCancel={cancelEdit}
          onSave={saveDraft}
        />
        <AdflowAudience allowDemoData={apiMode !== 'server'} insight={intelligence?.audience} loading={intelligenceLoading} />
      </div>
      <div className="adflow-bottom-grid">
        <AdflowBudget allowDemoData={apiMode !== 'server'} budget={budget} allocation={intelligence?.allocation} suggestedTargetRoi={intelligence?.suggestedTargetRoi} loading={intelligenceLoading} onSave={() => { if (intelligence) { setBudget(intelligence.suggestedDailyBudget); notify('预算建议已填入草稿，请保存计划'); } else { notify('暂无预算建议，请手动设置预算并保存计划'); } }} />
        <AdflowRules stopLoss={stopLoss} autoScale={autoScale} setStopLoss={setStopLoss} setAutoScale={setAutoScale} thresholds={thresholds} setThresholds={setThresholds} />
      </div>
    </div>
    <AdflowCampaignTable
      campaigns={apiMode === 'server' && (!campaignLoaded || campaignError) ? [] : state.campaigns}
      onLaunch={launchCampaign}
      onSubmitReview={submitCampaign}
      onToggle={togglePause}
      onToggleRule={toggleRule}
      onEdit={editCampaign}
      onSync={syncCampaign}
    />
    {saving && <div className="status blue">正在保存…</div>}
  </>;
}




