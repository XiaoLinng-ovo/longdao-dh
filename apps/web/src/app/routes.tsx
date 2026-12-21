import { VideoDownloadPanel, useVideoDownloadFlow } from '../pages/video-materials/VideoDownloadPanel';
import { downloadBatchState, sameDownloadSelection } from '../services/video-download-state';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { originalFissionApi } from '../services/fission-pipeline-api';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useCallback, lazy, useEffect, useRef, useState } from 'react';
const ContentFissionPage = lazy(() => import('../pages/content-fission/ContentFissionPage').then(module => ({ default: module.ContentFissionPage })));
const FissionBatchWorkspace = lazy(() => import('../pages/content-fission/FissionBatchWorkspace').then(module => ({ default: module.FissionBatchWorkspace })));
const ProductSelectionPage = lazy(() => import('../pages/product-selection/ProductSelectionPage').then(module => ({ default: module.ProductSelectionPage })));
const ProductRecreationPage = lazy(() => import('../pages/product-selection/ProductRecreationPage').then(module => ({ default: module.ProductRecreationPage })));
const VideoMaterialsPage = lazy(() => import('../pages/video-materials/VideoMaterialsPage').then(module => ({ default: module.VideoMaterialsPage })));
import type { PersistedWorkflow } from './types';
import { logOperation } from '../services/operation-log';
import { apiClient, apiMode } from '../services/api-client';
import { dataQueryKeys, useVideoMaterialsQuery } from '../services/data/query-hooks';
import { defaultVideoFilters } from '../services/data/platform-data-client';
import { defaultVideoMaterialsDraft } from './workflow-drafts';
import { hasUnlinkedFissionSource, missingFissionProductMessage, videoReadiness } from '../services/video-readiness';
import { useOptionalAuthSession } from '../features/auth/auth-session';

type RouteContext = { state: PersistedWorkflow; patch: (next: Partial<PersistedWorkflow>) => void; notify: (message: string) => void; startAction: (title: string, detail?: string) => void; finishAction: () => void };
type BulkDownloadItem = { sourceId:string; productId:string };
type BulkDownloadQueue = { items:BulkDownloadItem[]; completed:number; total:number };
const BULK_DOWNLOAD_QUEUE_KEY = 'longdao.video-bulk-download.v3';

function readBulkDownloadQueue(key: string | null): BulkDownloadQueue | null {
  if (!key) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<BulkDownloadQueue> | null;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    const items = parsed.items.filter((item): item is BulkDownloadItem => Boolean(item)
      && typeof item.sourceId === 'string' && Boolean(item.sourceId)
      && typeof item.productId === 'string' && Boolean(item.productId));
    const total = items.length;
    if (total !== parsed.items.length) return null;
    const completed = Number(parsed.completed);
    if (!Number.isInteger(total) || total <= 0 || !Number.isInteger(completed) || completed < 0 || completed >= total) return null;
    return { items, completed, total };
  } catch { return null; }
}

function saveBulkDownloadQueue(key: string | null, queue: BulkDownloadQueue | null) {
  if (!key) return;
  try {
    if (queue) localStorage.setItem(key, JSON.stringify(queue));
    else localStorage.removeItem(key);
  } catch { /* Storage can be unavailable; the active server batch still resumes. */ }
}

export function ProductRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const navigate = useNavigate();
  const location = useLocation();
  const changeProducts = (ids: string[], currentStep: 'product' | 'video') => {
    const selected = new Set(state.selectedProductIds);
    const unchanged = ids.length === selected.size && ids.every(id => selected.has(id));
    const scopeChanged = currentStep === 'video' && state.videoMaterials?.view === 'library';
    patch({ selectedProductIds: ids, ...(!unchanged || scopeChanged ? { selectedVideoIds: [], approved: false } : {}), currentStep,
      ...(currentStep === 'video' ? { videoMaterials: { ...defaultVideoMaterialsDraft, period: '全部周期', ...state.videoMaterials, view: 'selected' } } : {}) });
  };
  return <ProductSelectionPage key={location.key} snapshotId={new URLSearchParams(location.search).get('snapshot') ?? undefined} searchKeyword={new URLSearchParams(location.search).get('q') ?? undefined} selectedProductIds={state.selectedProductIds}
    onSelectedProductIdsChange={(ids) => { changeProducts(ids, 'product'); logOperation('product.select', String(ids.length) + ' selected'); }}
    onApplySnapshot={(ids) => {
      if (!ids.length) { notify('当前快照没有可投放商品'); return; }
      changeProducts(ids, 'video'); logOperation('product.snapshot.apply', String(ids.length) + ' selected');
      navigate('/video-materials', { state: { videoScope: 'selected' } });
    }}
    onConfirm={() => {
      if (!state.selectedProductIds.length) { notify('请至少选择一个商品'); return; }
      changeProducts(state.selectedProductIds, 'video'); logOperation('product.confirm');
      navigate('/video-materials', { state: { videoScope: 'selected' } });
    }} />;
}

export function ProductRecreationRoute({ state, patch }: RouteContext) {
  const navigate = useNavigate();
  const {recreationSessionId:routeSessionId}=useParams<{recreationSessionId:string}>();
  const sessionId=routeSessionId??state.recreationSessionId;
  return <ProductRecreationPage
    key={routeSessionId}
    recreationSessionId={sessionId}
    selectedVideoIds={state.recreationSessionId === sessionId ? state.recreationSelectedVideoIds : undefined}
    onSessionChange={(recreationSessionId, savedSourceVideoIds) => {
      patch({ flowMode: 'recreation', recreationSessionId,
        ...(state.recreationSessionId !== recreationSessionId || state.recreationSelectedVideoIds === undefined
          ? { recreationSelectedVideoIds: savedSourceVideoIds ?? [] } : {}),
      });
      logOperation('recreation.session.open', recreationSessionId);
      if(!routeSessionId)navigate('/recreation/sessions/'+recreationSessionId,{replace:true});
    }}
    onReferenceVideoUploaded={(videoId) => {
      patch({
        flowMode: 'recreation',
        recreationSelectedVideoIds: [...new Set([...(state.recreationSelectedVideoIds ?? []), videoId])],
      });
      logOperation('recreation.reference_video.upload', videoId);
    }}
    onSelectedVideoIdsChange={ids => patch({ flowMode: 'recreation', recreationSelectedVideoIds: ids })}
    onChooseLibrary={() => navigate('/recreation/video-materials')}
    onContinue={() => {
      patch({ flowMode: 'recreation', currentStep: 'fission' });
      navigate('/recreation/content-fission');
    }}
  />;
}

export function RecreationVideoRoute({ state, patch, notify }: RouteContext) {
  const navigate = useNavigate();
  const location = useLocation();
  const selectedVideoIds = state.recreationSelectedVideoIds ?? [];
  return <VideoMaterialsPage
    key={location.key}
    recreationMode
    draftKey="recreationVideoMaterials"
    initialView={state.recreationVideoMaterials?.view ?? 'library'}
    selectedProductIds={[]}
    selectedVideoIds={selectedVideoIds}
    confirmLabel="确认选择，返回复刻准备"
    onSelectedVideoIdsChange={(ids) => {
      patch({ flowMode: 'recreation', recreationSelectedVideoIds: ids });
      logOperation('recreation.video.select', String(ids.length));
    }}
    onConfirm={() => {
      if (!state.recreationSessionId) { notify('请先在复刻准备中上传至少一张参考图'); navigate('/recreation'); return; }
      if (!selectedVideoIds.length) { notify('请至少选择一个参考视频'); return; }
      patch({ flowMode: 'recreation' });
      navigate('/recreation/sessions/' + state.recreationSessionId);
    }}
  />;
}

export function VideoRoute(props: RouteContext) {
  const session = useOptionalAuthSession()?.session;
  const queueKey = session?.id && session.workspaceId
    ? BULK_DOWNLOAD_QUEUE_KEY + ':' + session.id + ':' + session.workspaceId : null;
  return <ScopedVideoRoute key={queueKey ?? 'anonymous'} {...props} queueKey={queueKey} />;
}

function ScopedVideoRoute({ state, patch, notify, queueKey }: RouteContext & { queueKey: string | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const bulkQueueRef = useRef<BulkDownloadQueue | null>(readBulkDownloadQueue(queueKey));
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [bulkProgress, setBulkProgress] = useState<{completed:number;total:number;done?:boolean}|null>(() => {
    const queue = bulkQueueRef.current;
    return queue ? { completed: queue.completed, total: queue.total } : null;
  });
  const continueBulkRef = useRef<() => void>(() => undefined);
  const downloads = useVideoDownloadFlow({ enabled: apiMode === 'server', onReady: (batch) => {
    if (batch.purpose === 'bulk') {
      const queue = bulkQueueRef.current;
      if (!queue) return;
      const expectedItems = queue.items.slice(queue.completed, queue.completed + 50);
      const expected = expectedItems.map(item => item.sourceId);
      if (!sameDownloadSelection(batch.selection?.sourceIds ?? batch.jobs.map(job => job.sourceId), expected)) return;
      if (batch.selection && !sameDownloadSelection(batch.selection.productIds, expectedItems.map(item => item.productId))) return;
      queue.completed += batch.jobs.length;
      saveBulkDownloadQueue(queueKey, queue);
      setBulkProgress({ completed: queue.completed, total: queue.total, done: queue.completed >= queue.total });
      logOperation('video.download.bulk.batch', `${queue.completed}/${queue.total}`);
      continueBulkRef.current();
      return;
    }
    if (!sameDownloadSelection(batch.selection?.sourceIds ?? batch.jobs.map(job => job.sourceId), state.selectedVideoIds)
      || (batch.selection && !sameDownloadSelection(batch.selection.productIds, state.selectedProductIds))) {
      notify('下载已完成，可在素材库查看；当前选择未改变');
      return;
    }
    const selectedVideoIds = batch.jobs.map(job => job.materialId).filter((id): id is string => Boolean(id));
    if (selectedVideoIds.length !== batch.jobs.length) { notify('原视频入库回执不完整，请刷新下载任务'); return; }
    patch({ selectedProductIds: [...new Set(batch.jobs.map(job => job.productId))], selectedVideoIds, currentStep: 'fission', approved: false });
    logOperation('video.download.to.fission', batch.id);
    navigate('/content-fission', { state: { newCreation: true } });
  }, onCancel: (batch) => {
    if (batch.purpose !== 'bulk') return;
    bulkQueueRef.current = null;
    saveBulkDownloadQueue(queueKey, null);
    setBulkProgress(null);
    logOperation('video.download.bulk.cancel', batch.id);
  }});
  continueBulkRef.current = () => {
    const queue = bulkQueueRef.current;
    if (!queue) return;
    void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() });
    if (queue.completed >= queue.total) {
      bulkQueueRef.current = null;
      saveBulkDownloadQueue(queueKey, null);
      notify(`批量原视频入库完成：${queue.total} 条`);
      return;
    }
    const next = queue.items.slice(queue.completed, queue.completed + 50);
    if (!next.length) {
      bulkQueueRef.current = null;
      saveBulkDownloadQueue(queueKey, null);
      notify(`批量原视频入库结束：成功提交 ${queue.completed}/${queue.total} 条`);
      return;
    }
    void downloads.start(next.map(item => item.sourceId), [...new Set(next.map(item => item.productId))], 'bulk');
  };
  useEffect(() => {
    if (apiMode !== 'server' || downloads.restoring || downloads.busy || downloads.batch || downloads.error) return;
    const queue = readBulkDownloadQueue(queueKey);
    if (!queue) return;
    bulkQueueRef.current = queue;
    setBulkProgress({ completed: queue.completed, total: queue.total });
    const batch = queue.items.slice(queue.completed, queue.completed + 50);
    void downloads.start(batch.map(item => item.sourceId), [...new Set(batch.map(item => item.productId))], 'bulk');
  }, [downloads.batch, downloads.busy, downloads.error, downloads.restoring, queueKey]);
  const startBulkDownload = async () => {
    try {
      const items = await apiClient.videos.list({ ...defaultVideoFilters, period: '全部周期' });
      if (!mounted.current) return;
      const eligible = items.filter(item => Boolean(item.sourceUrl?.trim()) && !videoReadiness(item).readyForFission);
      if (!eligible.length) { notify('没有需要下载并上传的已采集视频'); return; }
      const queueItems = eligible.map(item => ({ sourceId: item.id, productId: item.productId }));
      const queue = { items: queueItems, completed: 0, total: queueItems.length };
      bulkQueueRef.current = queue;
      saveBulkDownloadQueue(queueKey, queue);
      setBulkProgress({ completed: 0, total: queueItems.length });
      const first = queueItems.slice(0, 50);
      await downloads.start(first.map(item => item.sourceId), [...new Set(first.map(item => item.productId))], 'bulk');
      notify(`已开始批量原视频入库：共 ${queueItems.length} 条，每批最多 50 条`);
    } catch (reason) {
      bulkQueueRef.current = null;
      saveBulkDownloadQueue(queueKey, null);
      notify(reason instanceof Error ? reason.message : '读取待入库视频失败');
    }
  };
  const unfinished = downloadBatchState(downloads.batch) === 'active';
  const clearStaleSelection = useCallback(() => {
    patch({ selectedProductIds: [], selectedVideoIds: [], currentStep: 'product' });
    notify('原选品已失效，已自动切回全部素材库');
  }, [notify, patch]);
  return <>
    <VideoMaterialsPage key={location.key} searchKeyword={new URLSearchParams(location.search).get('q') ?? undefined} initialView={state.videoMaterials?.view ?? (location.state?.videoScope === 'selected' ? 'selected' : 'library')} selectedProductIds={state.selectedProductIds} selectedVideoIds={state.selectedVideoIds}
      headerActions={apiMode === 'server' ? <VideoDownloadPanel flow={downloads} /> : undefined}
      confirmLabel={apiMode === 'server' ? (downloads.restoring ? '正在恢复素材任务…' : downloads.busy ? '正在处理…' : unfinished ? '查看素材准备进度' : '准备素材并进入裂变 ↗') : undefined}
      confirmDisabled={apiMode === 'server' && (downloads.busy || downloads.restoring)}
      readyConfirmLabel={apiMode === 'server' && !downloads.busy && !downloads.restoring ? '进入裂变 ↗' : undefined}
      confirmWithoutSelection={apiMode === 'server' && unfinished}
      onUseApprovedForAdflow={(videoIds) => { patch({ selectedVideoIds: videoIds, currentStep: 'adflow' }); logOperation('video.approved.to.adflow', String(videoIds.length)); navigate('/adflow'); }}
      onSelectedVideoIdsChange={(ids) => { patch({ selectedVideoIds: ids, currentStep: 'video' }); logOperation('video.select', String(ids.length)); }}
      onStaleSelection={clearStaleSelection}
      onBulkDownload={apiMode === 'server' ? () => void startBulkDownload() : undefined}
      bulkDownloadDisabled={downloads.busy || downloads.restoring || unfinished}
      bulkDownloadProgress={bulkProgress}
      onConfirm={(selectedVideos) => {
        if (apiMode === 'server' && !downloads.busy && !downloads.restoring && state.selectedVideoIds.length
          && selectedVideos && sameDownloadSelection(selectedVideos.map(video => video.id), state.selectedVideoIds)
          && selectedVideos.every(video => videoReadiness(video).readyForFission)) {
          if (hasUnlinkedFissionSource(selectedVideos)) { notify(missingFissionProductMessage); return; }
          patch({ currentStep: 'fission', approved: false }); navigate('/content-fission', { state: { newCreation: true } }); return;
        }
        if (apiMode === 'server' && unfinished) { downloads.show(); return; }
        if (!state.selectedVideoIds.length) { notify('请至少选择一个视频素材'); return; }
        if (apiMode === 'server' && selectedVideos && hasUnlinkedFissionSource(selectedVideos)) { notify(missingFissionProductMessage); return; }
        if (apiMode === 'server') { void downloads.start(state.selectedVideoIds, state.selectedProductIds); return; }
        patch({ currentStep: 'fission', approved: false }); navigate('/content-fission', { state: { analyzeVideoId: state.selectedVideoIds[0] } });
      }} />
  </>;
}
export function FissionRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const {batchId}=useParams<{batchId:string}>();
  const location=useLocation();
  if (apiMode === 'server' && !batchId && location.state?.newCreation !== true) return <section className="state-page" aria-label="裂变短视频准备">
    <h2>裂变短视频</h2>
    <div className="inline-actions">
      <Link className="btn primary" to="/product-selection">选择商品</Link>
      <Link className="btn outline" to="/video-materials">选择视频素材</Link>
      <Link className="btn outline" to="/creation-history">查看创作记录</Link>
    </div>
  </section>;
  return apiMode==='server'?<FissionBatchWorkspace key={batchId??location.key+':'+state.selectedVideoIds.join('|')} state={state} notify={notify} onChangeSource={batch=>{
    const videos=batch.items.map(item=>item.sourceVideoId);
    if(batch.recreationSessionId)patch({flowMode:'recreation',recreationSessionId:batch.recreationSessionId,recreationSelectedVideoIds:videos});
    else patch({flowMode:'product',selectedVideoIds:videos,selectedProductIds:[...new Set(batch.items.flatMap(item=>item.productId?[item.productId]:[]))]});
  }}/>:<SingleFissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction}/>;
}

export function RecreationFissionRoute({ state, patch, notify, startAction, finishAction }: RouteContext) {
  const location=useLocation();
  const selectedVideoIds = state.recreationSelectedVideoIds ?? [];
  if (!state.recreationSessionId) return <div className="state-page"><span className="state-icon">!</span><h2>请先准备复刻参考图</h2><p>复刻模块需要至少一张已确认的参考图，再选择需要分析的参考视频。</p><div className="inline-actions"><Link className="btn primary" to="/recreation">返回复刻准备</Link><Link className="btn outline" to="/creation-history">查看创作记录</Link></div></div>;
  return apiMode === 'server'
    ? <FissionBatchWorkspace key={`${location.key}:${state.recreationSessionId}:${selectedVideoIds.join('|')}`} state={state} notify={notify} recreationMode />
    : <SingleFissionRoute state={{ ...state, selectedProductIds: [], selectedVideoIds, fission: state.recreationFission ?? state.fission }} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} recreationMode />;
}

export function SingleFissionRoute({ state, patch, notify, startAction, finishAction, recreationMode = false }: RouteContext & { recreationMode?: boolean }) {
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
  const selectedProductId = recreationMode ? undefined : apiMode === 'server' ? sourceQuery.data?.productId : state.selectedProductIds[0];
  const sameSource = state.fission.sourceVideoId === selectedVideoId && state.fission.sourceProductId === selectedProductId;
  const persistedFission = apiMode === 'server' && !sameSource ? undefined : state.fission;
  const pendingFilters = { ...defaultVideoFilters, productIds: selectedProductId ? [selectedProductId] : [] };
  const pendingMaterialsQuery = useVideoMaterialsQuery({ filters: pendingFilters, enabled: apiMode === 'server' && Boolean(selectedProductId), refetchInterval: 5000 });
  const generationTaskIds = [persistedFission?.productVideoTaskId, persistedFission?.batchTaskId].filter((id): id is string => Boolean(id));
  const generatedMaterials = pendingMaterialsQuery.data?.filter((item) => item.productId === selectedProductId && Boolean(item.generationTaskId) && generationTaskIds.includes(item.generationTaskId!)) ?? [];
  return <ContentFissionPage key={selectedVideoId + ':' + (selectedProductId ?? '')} count={state.count} approved={(apiMode !== 'server' || sameSource) && state.approved} persistedFission={persistedFission} productId={selectedProductId} recreationSessionId={recreationMode ? state.recreationSessionId : undefined} videoId={selectedVideoId} sourceMaterial={sourceMaterial} sourceLoading={apiMode === 'server' && Boolean(selectedVideoId) && sourceQuery.isPending} sourceError={sourceQuery.error instanceof Error ? sourceQuery.error.message : sourceQuery.isError ? '源素材加载失败，请刷新页面重试' : ''} autoAnalyze={location.state?.analyzeVideoId === selectedVideoId && Boolean(selectedVideoId)} selectedVideoCount={state.selectedVideoIds.length} generatedMaterials={generatedMaterials} onGeneratedMaterialsChange={() => { void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials(pendingFilters) }); void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() }); }} onOpenReview={() => navigate('/generation-tasks')} onFissionChange={(fission) => patch(recreationMode ? { recreationFission: fission } : { fission })} onCountChange={(count) => patch({ count })} onApprovedChange={(approved) => { patch({ approved }); logOperation('content.approve', String(approved)); }} onNotify={notify} startAction={startAction} finishAction={finishAction} onChangeVideo={() => navigate(recreationMode ? '/recreation/video-materials' : '/video-materials')} onPushToAdflow={() => { const usableIds = generatedMaterials.filter((item) => item.assetId && item.sourceUrl && item.mediaRendered !== false).map((item) => item.id); patch({ currentStep: 'adflow', ...(apiMode === 'server' ? { selectedVideoIds: usableIds } : {}) }); logOperation('content.push.adflow'); navigate('/adflow'); }} />;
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
