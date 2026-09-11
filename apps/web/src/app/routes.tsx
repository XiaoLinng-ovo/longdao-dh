import { Link, useNavigate } from 'react-router-dom';
import { ContentFissionPage } from '../pages/content-fission/ContentFissionPage';
import { ProductSelectionPage } from '../pages/product-selection/ProductSelectionPage';
import { VideoMaterialsPage } from '../pages/video-materials/VideoMaterialsPage';
import type { PersistedWorkflow } from './types';
import { logOperation } from '../services/operation-log';

type RouteContext = { state: PersistedWorkflow; patch: (next: Partial<PersistedWorkflow>) => void; notify: (message: string) => void };

export function ProductRoute({ state, patch, notify }: RouteContext) {
  const navigate = useNavigate();
  return <ProductSelectionPage selectedProductIds={state.selectedProductIds} onSelectedProductIdsChange={(ids) => { patch({ selectedProductIds: ids, currentStep: 'product' }); logOperation('product.select', `${ids.length} selected`); }} onConfirm={() => { if (!state.selectedProductIds.length) { notify('请至少选择一个商品'); return; } patch({ currentStep: 'video' }); logOperation('product.confirm'); navigate('/video-materials'); }} />;
}

export function VideoRoute({ state, patch, notify }: RouteContext) {
  const navigate = useNavigate();
  return <VideoMaterialsPage selectedProductIds={state.selectedProductIds} selectedVideoIds={state.selectedVideoIds} onSelectedVideoIdsChange={(ids) => { patch({ selectedVideoIds: ids, currentStep: 'video' }); logOperation('video.select', `${ids.length} selected`); }} onConfirm={() => { if (!state.selectedVideoIds.length) { notify('请至少选择一个视频素材'); return; } patch({ currentStep: 'fission' }); logOperation('video.confirm'); navigate('/content-fission'); }} />;
}

export function FissionRoute({ state, patch, notify }: RouteContext) {
  const navigate = useNavigate();
  return <ContentFissionPage count={state.count} approved={state.approved} persistedFission={state.fission} productId={state.selectedProductIds[0]} videoId={state.selectedVideoIds[0]} onFissionChange={(fission) => patch({ fission })} onCountChange={(count) => patch({ count })} onApprovedChange={(approved) => { patch({ approved }); logOperation('content.approve', String(approved)); }} onNotify={notify} onChangeVideo={() => navigate('/video-materials')} onPushToAdflow={() => { patch({ currentStep: 'adflow' }); logOperation('content.push.adflow'); navigate('/adflow'); }} />;
}

export function ForbiddenPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无财务看板权限</h2><p>当前品牌运营角色可以访问商品、内容、投流和营销分析。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

export function PermissionDeniedPage() {
  return <div className="state-page"><span className="state-icon">403</span><h2>暂无访问权限</h2><p>当前角色没有访问该模块的权限，请切换工作空间角色后重试。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

export function NotFoundPage() {
  return <div className="state-page"><span className="state-icon">404</span><h2>页面不存在</h2><p>你访问的页面可能已被移动。</p><Link className="btn primary" to="/dashboard">返回总览</Link></div>;
}

