import { VideoDownloadPanel, useVideoDownloadFlow } from '../pages/video-materials/VideoDownloadPanel';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
const ContentFissionPage = lazy(() => import('../pages/content-fission/ContentFissionPage').then(module => ({ default: module.ContentFissionPage })));
const FissionBatchWorkspace = lazy(() => import('../pages/content-fission/FissionBatchWorkspace').then(module => ({ default: module.FissionBatchWorkspace })));
const ProductSelectionPage = lazy(() => import('../pages/product-selection/ProductSelectionPage').then(module => ({ default: module.ProductSelectionPage })));
const VideoMaterialsPage = lazy(() => import('../pages/video-materials/VideoMaterialsPage').then(module => ({ default: module.VideoMaterialsPage })));
import type { PersistedWorkflow } from './types';
import { logOperation } from '../services/operation-log';
import { apiClient, apiMode } from '../services/api-client';
import { dataQueryKeys, useVideoMaterialsQuery } from '../services/data/query-hooks';
import { defaultVideoFilters } from '../services/data/platform-data-client';
import { defaultVideoMaterialsDraft } from './workflow-drafts';

type RouteContext = { state: PersistedWorkflow; patch: (next: Partial<PersistedWorkflow>) => void; notify: (message: string) => void; startAction: (title: string, detail?: string) => void; finishAction: () => void };

export function ProductRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  const changeProducts = (ids: string[], currentStep: 'product' | 'video') => {
    const selected = new Set(state.selectedProductIds);
    const unchanged = ids.length === selected.size && ids.every(id => selected.has(id));
    const scopeChanged = currentStep === 'video' && state.videoMaterials?.view === 'library';
    patch({ selectedProductIds: ids, ...(!unchanged || scopeChanged ? { selectedVideoIds: [], approved: false } : {}), currentStep,
      ...(currentStep === 'video' ? { videoMaterials: { ...defaultVideoMaterialsDraft, period: '全部周期', ...state.videoMaterials, view: 'selected' } } : {}) });
  };
  return <ProductSelectionPage selectedProductIds={state.selectedProductIds}
    onSelectedProductIdsChange={(ids) => { changeProducts(ids, 'product'); logOperation('product.select', String(ids.length) + ' selected'); }}
    onApplySnapshot={(ids) => {
      if (!ids.length) { notify('当前快照没有可投放商品'); return; }
      changeProducts(ids, 'video'); logOperation('product.snapshot.apply', String(ids.length) + ' selected');
      navigate('/video-materials', { state: { videoScope: 'selected' } });
    }}
    onConfirm={() => {
      if (!state.selectedProductIds.length) { notify('请至少选择一个商品'); return; }
      startAction('正在进入素材推荐', '正在整理已选商品并匹配高转化视频…');
      changeProducts(state.selectedProductIds, 'video'); logOperation('product.confirm');
      navigate('/video-materials', { state: { videoScope: 'selected' } }); window.setTimeout(finishAction, 350);
    }} />;
}

export function VideoRoute({ state, patch, notify }: RouteContext) {
  const navigate = useNavigate();
  const location = useLocation();
  const downloads = useVideoDownloadFlow({ enabled: apiMode === 'server', onReady: (batch) => {
    const selectedVideoIds = batch.jobs.map(job => job.materialId).filter((id): id is string => Boolean(id));
    if (selectedVideoIds.length !== batch.jobs.length) { notify('原视频入库回执不完整，请刷新下载任务'); return; }
    patch({ selectedProductIds: [...new Set(batch.jobs.map(job => job.productId))], selectedVideoIds, currentStep: 'fission', approved: false });
    logOperation('video.download.to.fission', batch.id);
    navigate('/content-fission');
  }});
  const unfinished = Boolean(downloads.batch && !downloads.batch.ready);
  return <>
    {apiMode === 'server' && <VideoDownloadPanel flow={downloads} />}
    <VideoMaterialsPage key={location.key} initialView={state.videoMaterials?.view ?? (location.state?.videoScope === 'selected' ? 'selected' : 'library')} selectedProductIds={state.selectedProductIds} selectedVideoIds={state.selectedVideoIds}
      confirmLabel={apiMode === 'server' ? (downloads.restoring ? '正在恢复下载任务…' : downloads.busy ? '正在处理…' : unfinished ? '查看下载进度' : '下载原视频并进入裂变 ↗') : undefined}
      confirmDisabled={apiMode === 'server' && (downloads.busy || downloads.restoring)}
      confirmWithoutSelection={apiMode === 'server' && unfinished}
      onUseApprovedForAdflow={(videoIds) => { patch({ selectedVideoIds: videoIds, currentStep: 'adflow' }); logOperation('video.approved.to.adflow', String(videoIds.length)); navigate('/adflow'); }}
      onSelectedVideoIdsChange={(ids) => { patch({ selectedVideoIds: ids, currentStep: 'video' }); logOperation('video.select', String(ids.length)); }}
      onConfirm={() => {
        if (apiMode === 'server' && unfinished) { downloads.show(); return; }
        if (!state.selectedVideoIds.length) { notify('请至少选择一个视频素材'); return; }
        if (apiMode === 'server') { void downloads.start(state.selectedVideoIds, state.selectedProductIds); return; }
        patch({ currentStep: 'fission', approved: false }); navigate('/content-fission', { state: { analyzeVideoId: state.selectedVideoIds[0] } });
      }} />
  </>;
}
export function FissionRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  return apiMode==='server'?<FissionBatchWorkspace key={state.selectedVideoIds.join('|')} state={state} notify={notify}/>:<SingleFissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction}/>;
}

function SingleFissionRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const selectedVideoId = state.selectedVideoIds[0];
  const sourceQuery = useQuery({
    queryKey: [...dataQueryKeys.all, 'fission-source', selectedVideoId, state.selectedProductIds],
    queryFn: () => apiClient.videos.getFissionSource(selectedVideoId, state.selectedProductIds),
    enabled: apiMode === 'server' && Boolean(selectedVideoId),
    retry: false,
  });
  const sourceMaterial = sourceQuery.data?.material;
  const selectedProductId = apiMode === 'server' ? sourceQuery.data?.productId : state.selectedProductIds[0];
  const sameSource = state.fission.sourceVideoId === selectedVideoId && state.fission.sourceProductId === selectedProductId;
  const persistedFission = apiMode === 'server' && !sameSource ? undefined : state.fission;
  const pendingFilters = { ...defaultVideoFilters, productIds: selectedProductId ? [selectedProductId] : [] };
  const pendingMaterialsQuery = useVideoMaterialsQuery({ filters: pendingFilters, enabled: apiMode === 'server' && Boolean(selectedProductId), refetchInterval: 5000 });
  const generationTaskIds = [persistedFission?.productVideoTaskId, persistedFission?.batchTaskId].filter((id): id is string => Boolean(id));
  const generatedMaterials = pendingMaterialsQuery.data?.filter((item) => item.productId === selectedProductId && Boolean(item.generationTaskId) && generationTaskIds.includes(item.generationTaskId!)) ?? [];
  return <ContentFissionPage key={selectedVideoId + ':' + (selectedProductId ?? '')} count={state.count} approved={(apiMode !== 'server' || sameSource) && state.approved} persistedFission={persistedFission} productId={selectedProductId} videoId={selectedVideoId} sourceMaterial={sourceMaterial} sourceLoading={apiMode === 'server' && Boolean(selectedVideoId) && sourceQuery.isPending} sourceError={sourceQuery.error instanceof Error ? sourceQuery.error.message : sourceQuery.isError ? '源素材加载失败，请刷新页面重试' : ''} autoAnalyze={location.state?.analyzeVideoId === selectedVideoId && Boolean(selectedVideoId)} selectedVideoCount={state.selectedVideoIds.length} generatedMaterials={generatedMaterials} onGeneratedMaterialsChange={() => { void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials(pendingFilters) }); void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() }); }} onOpenReview={() => navigate('/review-center')} onFissionChange={(fission) => patch({ fission })} onCountChange={(count) => patch({ count })} onApprovedChange={(approved) => { patch({ approved }); logOperation('content.approve', String(approved)); }} onNotify={notify} startAction={startAction} finishAction={finishAction} onChangeVideo={() => navigate('/video-materials')} onPushToAdflow={() => { const usableIds = generatedMaterials.filter((item) => item.assetId && item.sourceUrl && item.mediaRendered !== false).map((item) => item.id); patch({ currentStep: 'adflow', ...(apiMode === 'server' ? { selectedVideoIds: usableIds } : {}) }); logOperation('content.push.adflow'); navigate('/adflow'); }} />;
}

export function ForbiddenPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无财务看板权限</h2><p>当前品牌运营角色可以访问选品、素材筛选和短视频创作。</p><Link className="btn primary" to="/product-selection">返回选品</Link></div>;
}

export function PermissionDeniedPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无访问权限</h2><p>当前账号没有访问该模块的权限，请退出当前账号后重新登录具备相应权限的账号。</p><Link className="btn primary" to="/product-selection">返回选品</Link></div>;
}

export function NotFoundPage() {
  return <div className="state-page"><span className="state-icon">404</span><h2>页面不存在</h2><p>你访问的页面可能已被移动。</p><Link className="btn primary" to="/product-selection">返回选品</Link></div>;
}

import { lazy } from 'react';
