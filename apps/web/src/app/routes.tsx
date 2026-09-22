import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ContentFissionPage } from '../pages/content-fission/ContentFissionPage';
import { ProductSelectionPage } from '../pages/product-selection/ProductSelectionPage';
import { VideoMaterialsPage } from '../pages/video-materials/VideoMaterialsPage';
import type { PersistedWorkflow } from './types';
import { logOperation } from '../services/operation-log';
import { apiMode } from '../services/api-client';
import { dataQueryKeys, useVideoMaterialsQuery } from '../services/data/query-hooks';
import { defaultVideoFilters } from '../services/data/platform-data-client';

type RouteContext = { state: PersistedWorkflow; patch: (next: Partial<PersistedWorkflow>) => void; notify: (message: string) => void; startAction: (title: string, detail?: string) => void; finishAction: () => void };

export function ProductRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  return <ProductSelectionPage selectedProductIds={state.selectedProductIds} onSelectedProductIdsChange={(ids) => { patch({ selectedProductIds: ids, currentStep: 'product' }); logOperation('product.select', `${ids.length} selected`); }} onApplySnapshot={(ids) => { if (!ids.length) { notify('当前快照没有可投放商品'); return; } patch({ selectedProductIds: ids, selectedVideoIds: [], currentStep: 'video' }); logOperation('product.snapshot.apply', `${ids.length} selected`); navigate('/video-materials'); }} onConfirm={() => { if (!state.selectedProductIds.length) { notify('请至少选择一个商品'); return; } startAction('正在进入素材推荐', '正在整理已选商品并匹配高转化视频…'); patch({ currentStep: 'video' }); logOperation('product.confirm'); navigate('/video-materials'); window.setTimeout(finishAction, 350); }} />;
}

export function VideoRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  return <VideoMaterialsPage selectedProductIds={state.selectedProductIds} selectedVideoIds={state.selectedVideoIds} onUseApprovedForAdflow={(videoIds) => { patch({ selectedVideoIds: videoIds, currentStep: 'adflow' }); logOperation('video.approved.to.adflow', `${videoIds.length} approved`); navigate('/adflow'); }} onSelectedVideoIdsChange={(ids) => { patch({ selectedVideoIds: ids, currentStep: 'video' }); logOperation('video.select', `${ids.length} selected`); }} onConfirm={() => { if (!state.selectedVideoIds.length) { notify('请至少选择一个视频素材'); return; } startAction('正在开始裂变分析', '正在读取视频素材并准备单帧分析…'); patch({ currentStep: 'fission' }); logOperation('video.confirm'); navigate('/content-fission'); window.setTimeout(finishAction, 400); }} />;
}
export function FissionRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const selectedProductId = state.selectedProductIds[0];
  const pendingFilters = { ...defaultVideoFilters, reviewStatus: 'pending' as const, productIds: selectedProductId ? [selectedProductId] : [] };
  const pendingMaterialsQuery = useVideoMaterialsQuery({ filters: pendingFilters, enabled: apiMode === 'server' });
  const generatedMaterials = pendingMaterialsQuery.data?.filter((item) => item.productId === selectedProductId) ?? [];
  return <ContentFissionPage count={state.count} approved={state.approved} persistedFission={state.fission} productId={selectedProductId} videoId={state.selectedVideoIds[0]} generatedMaterials={generatedMaterials} onGeneratedMaterialsChange={() => { void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials(pendingFilters) }); void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() }); }} onOpenReview={() => navigate('/review-center')} onFissionChange={(fission) => patch({ fission })} onCountChange={(count) => patch({ count })} onApprovedChange={(approved) => { patch({ approved }); logOperation('content.approve', String(approved)); }} onNotify={notify} startAction={startAction} finishAction={finishAction} onChangeVideo={() => navigate('/video-materials')} onPushToAdflow={() => { patch({ currentStep: 'adflow' }); logOperation('content.push.adflow'); navigate('/adflow'); }} />;
}

export function ForbiddenPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无财务看板权限</h2><p>当前品牌运营角色可以访问商品、内容、投流和营销分析。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

export function PermissionDeniedPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无访问权限</h2><p>当前账号没有访问该模块的权限，请退出当前账号后重新登录具备相应权限的账号。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

export function NotFoundPage() {
  return <div className="state-page"><span className="state-icon">404</span><h2>页面不存在</h2><p>你访问的页面可能已被移动。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

