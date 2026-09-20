import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiClient, apiMode } from '../../services/api-client';
import { useRole } from '../../features/auth/useRole';
import { can, PERMISSIONS } from '../../features/auth/permissions';
import type { VideoMaterial } from '../../features/workspace/types';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import {
  useAiCostQuery,
  useProductsQuery,
  useVideoMaterialsQuery,
  useReviewCampaignsQuery,
  useCampaignsQuery,
  useReviewGenerationsQuery,
  useReviewsSummaryQuery,
  useReviewVideosQuery,
  useAdAccountsQuery,
} from '../../services/data/query-hooks';

const categoryLabel: Record<string, string> = {
  video: '视频素材审核',
  campaign: '投流计划审核',
  generation: '生成任务审核',
};

export function ReviewCenterPage() {
  const { role } = useRole();
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const summaryQuery = useReviewsSummaryQuery();
  const costQuery = useAiCostQuery();
  const videosQuery = useReviewVideosQuery();
  const campaignsQuery = useReviewCampaignsQuery();
  const approvedCampaignsQuery = useCampaignsQuery({ enabled: apiMode === 'server' });
  const adAccountsQuery = useAdAccountsQuery({ input: { status: 'active' }, enabled: apiMode === 'server' });
  const generationsQuery = useReviewGenerationsQuery();
  const approvedVideosQuery = useVideoMaterialsQuery({ filters: { reviewStatus: 'approved' }, enabled: apiMode === 'server' });
  const campaignProductsQuery = useProductsQuery({ filters: {}, enabled: apiMode === 'server' });
  const campaignVideosQuery = useVideoMaterialsQuery({ filters: {}, enabled: apiMode === 'server' });
  const [draftMessage, setDraftMessage] = useState('');
  const [creatingCampaignId, setCreatingCampaignId] = useState<string | null>(null);
  const canReview = can(role, PERMISSIONS.settingsManage);
  const summary = summaryQuery.data;
  const productNameMap = new Map((campaignProductsQuery.data ?? []).map((item) => [item.id, item.name]));
  const videoTitleMap = new Map((campaignVideosQuery.data ?? []).map((item) => [item.id, item.title]));

  const invalidateReviewData = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'reviews-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'review-videos'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'video-materials'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'review-campaigns'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'campaigns', 'all'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-data', 'review-generations'] });
  };

  const approveVideoMutation = useMutation({
    mutationFn: (id: string) => client.reviews.approveVideo(id),
    onSuccess: invalidateReviewData,
  });
  const rejectVideoMutation = useMutation({
    mutationFn: (input: { id: string; reason: string }) => client.reviews.rejectVideo(input.id, input.reason),
    onSuccess: invalidateReviewData,
  });
  const approveCampaignMutation = useMutation({
    mutationFn: (id: string) => client.reviews.approveCampaign(id),
    onSuccess: invalidateReviewData,
  });
  const rejectCampaignMutation = useMutation({
    mutationFn: (input: { id: string; reason: string }) => client.reviews.rejectCampaign(input.id, input.reason),
    onSuccess: invalidateReviewData,
  });
  const withdrawCampaignMutation = useMutation({
    mutationFn: (id: string) => client.campaigns.withdraw(id),
    onSuccess: invalidateReviewData,
  });
  const cancelGenerationTaskMutation = useMutation({
    mutationFn: (id: string) => apiClient.generationTasks.cancel(id),
    onSuccess: invalidateReviewData,
  });
  const retryGenerationTaskMutation = useMutation({
    mutationFn: (id: string) => apiClient.generationTasks.retry(id),
    onSuccess: invalidateReviewData,
  });



  const mutateReviewVideo = (id: string, action: 'approve' | 'reject', reason?: string) => {
    if (action === 'approve') void approveVideoMutation.mutateAsync(id).catch(() => undefined);
    else void rejectVideoMutation.mutateAsync({ id, reason: reason ?? '' }).catch(() => undefined);
  };

  const mutateReviewCampaign = (id: string, action: 'approve' | 'reject', reason?: string) => {
    if (action === 'approve') void approveCampaignMutation.mutateAsync(id).catch(() => undefined);
    else void rejectCampaignMutation.mutateAsync({ id, reason: reason ?? '' }).catch(() => undefined);
  };

  const createCampaignDraftFromVideo = async (video: VideoMaterial) => {
    setDraftMessage('');
    const accountPage = adAccountsQuery.data;
    const account = Array.isArray(accountPage) ? accountPage[0] : accountPage?.items?.[0];
    if (!account) {
      setDraftMessage('请先到广告账户页面创建并激活至少一个广告账户');
      return;
    }
    try {
      setCreatingCampaignId(video.id);
      const start = new Date();
      const end = new Date(start.getTime() + 7 * 86400000);
      await client.campaigns.save({
        accountId: account.id,
        productId: video.productId,
        videoId: video.id,
        dailyBudget: 12000,
        start: start.toISOString().slice(0, 10),
        end: end.toISOString().slice(0, 10),
        targetRoi: 2.5,
      });
      setDraftMessage('投流草稿已创建，可前往智能投流页补充预算并提交审核');
      invalidateReviewData();
    } catch (error) {
      setDraftMessage(error instanceof Error ? error.message : '创建投流草稿失败');
    } finally {
      setCreatingCampaignId(null);
    }
  };

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">10 · 审核与成本中心</span>
          <h2>待审核队列与 AI 成本分析</h2>
          <p>统一掌握视频、投流和生成任务的待审核数量，并查看 AI 成本、成功率和失败任务。</p>
        </div>
      </div>

      {summaryQuery.isLoading && <div className="state-page" role="status">正在加载审核汇总...</div>}
      {summaryQuery.isError && !summaryQuery.isLoading && <div className="state-page error" role="alert">审核汇总暂时无法加载，请稍后重试。</div>}
      {!summaryQuery.isLoading && !summaryQuery.isError && summary && (
        <div className="metric-grid">
          {summary.categories.map((item) => (
            <div className="metric-card" key={item.type}><span>{categoryLabel[item.type] ?? item.type}</span><strong>{item.count}</strong></div>
          ))}
          <div className="metric-card"><span>待处理总数</span><strong>{summary.total}</strong></div>
        </div>
      )}

      {apiMode === 'server' ? (
        <>
        <div className="table-panel">
          <div className="table-heading"><strong>已通过视频素材</strong><span>审核通过后可直接用于智能投流</span></div>
          {draftMessage ? <div className="status blue" role="status">{draftMessage}</div> : null}
          {approvedVideosQuery.isLoading ? <div className="state-page" role="status">正在加载已通过素材...</div> : null}
          {approvedVideosQuery.isError && !approvedVideosQuery.isLoading ? <div className="state-page error" role="alert">已通过素材加载失败。</div> : null}
          {!approvedVideosQuery.isLoading && !approvedVideosQuery.isError && approvedVideosQuery.data ? (
            approvedVideosQuery.data.length ? (
              <table>
                <thead><tr><th>素材</th><th>商品</th><th>达人</th><th>平台</th><th>操作</th></tr></thead>
                <tbody>
                  {approvedVideosQuery.data.slice(0, 5).map((video) => (
                    <tr key={video.id}>
                      <td>{video.title}</td>
                      <td>{productNameMap.get(video.productId) ?? video.productId}</td>
                      <td>{video.creatorName}</td>
                      <td>{video.platform}</td>
                      <td>
                        <button className="btn" onClick={() => void createCampaignDraftFromVideo(video)} disabled={creatingCampaignId === video.id}>创建投流草稿</button>
                        <a className="btn ghost" href="/adflow">去投流编辑</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="empty" role="status">暂无已通过视频素材，请先在下方通过裂变素材</div>
          ) : null}
        </div>

        <div className="table-panel">
          <div className="table-heading"><strong>已通过投流计划</strong><span>审核通过后可直接投放</span></div>
          {approvedCampaignsQuery.isLoading ? <div className="state-page" role="status">正在加载已通过投流计划...</div> : null}
          {approvedCampaignsQuery.isError && !approvedCampaignsQuery.isLoading ? <div className="state-page error" role="alert">已通过投流计划加载失败。</div> : null}
          {!approvedCampaignsQuery.isLoading && !approvedCampaignsQuery.isError && approvedCampaignsQuery.data ? (
            approvedCampaignsQuery.data.filter((campaign) => campaign.status === 'ready').length ? (
              <table>
                <thead><tr><th>计划 ID</th><th>商品</th><th>视频</th><th>预算</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {approvedCampaignsQuery.data.filter((campaign) => campaign.status === 'ready').slice(0, 5).map((campaign) => (
                    <tr key={campaign.id}>
                      <td>{campaign.id}</td>
                      <td>{productNameMap.get(campaign.productId) ?? campaign.productId}</td>
                      <td>{videoTitleMap.get(campaign.videoId) ?? campaign.videoId}</td>
                      <td>¥{campaign.budget.toLocaleString()}</td>
                      <td>待投放</td>
                      <td><a className="btn" href="/adflow">去投流投放</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="empty" role="status">暂无已通过投流计划</div>
          ) : null}
        </div>

      </>
      ) : null}

      <div className="table-panel">
        <div className="table-heading"><strong>待审核视频素材</strong><span>仅平台管理员可执行通过或驳回</span></div>
        {videosQuery.isLoading && <div className="state-page" role="status">正在加载待审核视频...</div>}
        {videosQuery.isError && !videosQuery.isLoading && <div className="state-page error" role="alert">待审核视频加载失败。</div>}
        {!videosQuery.isLoading && !videosQuery.isError && videosQuery.data && (
          videosQuery.data.length ? (
            <table>
              <thead><tr><th>素材</th><th>达人</th><th>平台</th><th>播放</th><th>转化率</th><th>生成内容摘要</th>{canReview ? <th>操作</th> : null}</tr></thead>
              <tbody>
                {videosQuery.data.map((video) => (
                  <tr key={video.id}>
                    <td>{video.title}</td>
                    <td>{video.creatorName}</td>
                    <td>{video.platform}</td>
                    <td>{video.views}</td>
                    <td>{video.conversionRate}%</td>
                    <td title={video.copyrightHint || video.spokenScript || ""}>{video.publishCopy || video.spokenScript || video.scriptHooks?.join(" / ") || "—"}</td>
                    {canReview ? (
                      <td>
                        <button className="btn" onClick={() => mutateReviewVideo(video.id, 'approve')}>通过</button>
                        <button className="btn ghost" onClick={() => { const reason = window.prompt('请输入驳回原因'); if (reason) mutateReviewVideo(video.id, 'reject', reason); }}>驳回</button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="empty" role="status">暂无待审核视频素材</div>
        )}
      </div>

      <div className="table-panel">
        <div className="table-heading"><strong>待审核投流计划</strong><span>仅平台管理员可执行通过或驳回</span></div>
        {campaignsQuery.isLoading && <div className="state-page" role="status">正在加载待审核投流计划...</div>}
        {campaignsQuery.isError && !campaignsQuery.isLoading && <div className="state-page error" role="alert">待审核投流计划加载失败。</div>}
        {!campaignsQuery.isLoading && !campaignsQuery.isError && campaignsQuery.data && (
          campaignsQuery.data.length ? (
            <table>
              <thead><tr><th>计划 ID</th><th>商品</th><th>视频</th><th>预算</th><th>状态</th>{canReview ? <th>操作</th> : null}</tr></thead>
              <tbody>
                {campaignsQuery.data.map((campaign) => (
                  <tr key={campaign.id}>
                    <td>{campaign.id}</td>
                    <td>{productNameMap.get(campaign.productId) ?? campaign.productId}</td>
                    <td>{videoTitleMap.get(campaign.videoId) ?? campaign.videoId}</td>
                    <td>¥{campaign.budget.toLocaleString()}</td>
                    <td>{campaign.status}</td>
                    {canReview ? (
                      <td>
                        <button className="btn" onClick={() => mutateReviewCampaign(campaign.id, 'approve')}>通过</button>
                        <button className="btn ghost" onClick={() => { const reason = window.prompt('请输入驳回原因'); if (reason) mutateReviewCampaign(campaign.id, 'reject', reason); }}>驳回</button>
                        <button className="btn ghost" onClick={() => void withdrawCampaignMutation.mutateAsync(campaign.id).catch(() => undefined)} data-testid="campaign.withdraw-pending">撤回审核</button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="empty" role="status">暂无待审核投流计划</div>
        )}
      </div>

      <div className="table-panel">
        <div className="table-heading"><strong>待审核生成任务</strong><span>查看排队/执行中的内容裂变任务</span></div>
        {generationsQuery.isLoading && <div className="state-page" role="status">正在加载生成任务...</div>}
        {generationsQuery.isError && !generationsQuery.isLoading && <div className="state-page error" role="alert">生成任务加载失败。</div>}
        {!generationsQuery.isLoading && !generationsQuery.isError && generationsQuery.data && (
          generationsQuery.data.length ? (
            <table>
              <thead><tr><th>任务 ID</th><th>类型</th><th>状态</th><th>进度</th><th>商品</th><th>输出资产</th><th>供应商/模型</th><th>错误</th><th>更新</th></tr></thead>
              <tbody>
                {generationsQuery.data.map((task) => (
                  <tr key={task.id}>
                    <td>{task.id}</td>
                    <td>{task.type}</td>
                    <td>{task.status}</td>
                    <td>{task.progress}%</td>
                    <td>{task.productId || '—'}</td>
                    <td>{task.outputAssetId || '—'}</td>
                    <td>{task.provider ? `${task.provider}/${task.model || '默认模型'}` : '—'}</td>
                    <td>{task.errorMessage || '—'}</td>
                    <td>{task.updatedAt}</td>
                    <td className="inline-actions">
                      {task.status === 'queued' || task.status === 'running' ? <button className="btn ghost small" onClick={() => void cancelGenerationTaskMutation.mutateAsync(task.id).catch(() => undefined)}>取消</button> : null}
                      {task.status === 'failed' ? <button className="btn ghost small" onClick={() => void retryGenerationTaskMutation.mutateAsync(task.id).catch(() => undefined)}>重试</button> : null}
                      <a className="btn ghost small" href="/generation-tasks">去任务中心</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="empty" role="status">暂无排队或执行中的生成任务</div>
        )}
      </div>

      {costQuery.isLoading && <div className="state-page" role="status">正在加载 AI 成本...</div>}
      {costQuery.isError && !costQuery.isLoading && <div className="state-page error" role="alert">AI 成本暂时无法加载。</div>}
      {!costQuery.isLoading && !costQuery.isError && costQuery.data && (
        <>
          <div className="metric-grid">
            <div className="metric-card"><span>总任务</span><strong>{costQuery.data.summary.totalTasks}</strong></div>
            <div className="metric-card"><span>成功任务</span><strong>{costQuery.data.summary.totalSucceeded}</strong></div>
            <div className="metric-card"><span>失败任务</span><strong>{costQuery.data.summary.totalFailed}</strong></div>
            <div className="metric-card"><span>总成本</span><strong>¥{costQuery.data.summary.totalCostAmount.toFixed(2)}</strong></div>
          </div>

          {costQuery.data.items.length > 0 ? (
            <div className="table-panel">
              <table>
                <thead><tr><th>供应商</th><th>模型</th><th>Prompt 版本</th><th>任务</th><th>成功</th><th>失败</th><th>成本</th></tr></thead>
                <tbody>
                  {costQuery.data.items.map((item, index) => (
                    <tr key={index}><td>{item.provider}</td><td>{item.model}</td><td>{item.promptVersion || '—'}</td><td>{item.tasks}</td><td>{item.succeeded}</td><td>{item.failed}</td><td>¥{item.costAmount.toFixed(2)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty" role="status">暂无 AI 成本数据</div>
          )}
        </>
      )}
    </div>
  );
}
