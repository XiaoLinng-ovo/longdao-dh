import { useFailureState } from '../../app/useFailureFeedback';
import { ArrowRight, CheckCircle2, FolderOpen, ImagePlus, LoaderCircle, Video, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/api-client';
import { apiBaseUrl } from '../../services/api-config';
import { originalFissionApi, type ProductBrief } from '../../services/fission-pipeline-api';
import { ReferenceImageOptimizer } from '../../components/ReferenceImageOptimizer';
import { ResourcePickerButton } from '../../components/ResourcePickerButton';
import type { VideoMaterial } from '../../features/workspace/types';
import { videoReadiness } from '../../services/video-readiness';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';

type Props = {
  recreationSessionId?: string;
  selectedVideoIds?: string[];
  onSessionChange(id: string, savedSourceVideoIds?: string[]): void;
  onReferenceVideoUploaded?(videoId: string): void;
  onSelectedVideoIdsChange?(ids: string[]): void;
  onChooseLibrary?(): void;
  onContinue?(): void;
};

const emptyBrief = (): ProductBrief => ({ name: '复刻素材', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] });
const fileTitle = (file: File) => file.name.replace(/\.[^.]+$/, '').trim() || '本地参考短视频';

export function ProductRecreationPrep(props: Props) {
  const scope = useResourceScope();
  return <ScopedProductRecreationPrep key={`${scope}:${props.recreationSessionId ?? ''}`} {...props} />;
}

function ScopedProductRecreationPrep({ recreationSessionId, selectedVideoIds, onSessionChange, onReferenceVideoUploaded, onSelectedVideoIdsChange, onChooseLibrary, onContinue }: Props) {
  const scope = useResourceScope();
  const [sessionId, setSessionId] = useState(recreationSessionId);
  const [brief, setBrief] = useState<ProductBrief>(emptyBrief());
  const [loading, setLoading] = useState(true);
  const [imageBusy, setImageBusy] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useFailureState('复刻准备', true);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [sourceMode, setSourceMode] = useState<'upload' | 'library'>('upload');
  const [localVideoIds, setLocalVideoIds] = useState<string[]>([]);
  const [sources, setSources] = useState<Array<{ id: string; material?: VideoMaterial; error?: string }>>([]);
  const [sourceRetry, setSourceRetry] = useState(0);
  const sourceCache = useRef(new Map<string, VideoMaterial>());
  const videoIds = selectedVideoIds ?? localVideoIds;
  const createdSession = useRef<Promise<string> | null>(null);
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;

  useEffect(() => {
    let active = true;
    setLoading(true); setLoadError(false); setError('');
    const loadSession = async () => {
    const id = recreationSessionId ?? await (createdSession.current ??= originalFissionApi
      .request<ProductBrief & { id: string }>('recreation-sessions', 'POST', {})
      .then((created) => created.id)
      .catch((cause) => {
        createdSession.current = null;
        throw cause;
      }));
    const saved = await originalFissionApi.request<ProductBrief & { sourceVideoIds?: string[] }>(`recreation-sessions/${id}`);
    if (!active) return;
    setSessionId(id);
    setBrief(saved);
    setLocalVideoIds(saved.sourceVideoIds ?? []);
    onSessionChangeRef.current(id, saved.sourceVideoIds ?? []);
  };
    void loadSession().catch((cause) => {
      if (active) { setLoadError(true); setError(cause instanceof Error ? cause.message : '复刻资料加载失败，请重试'); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [recreationSessionId, reload]);

  useEffect(() => {
    let active = true;
    void Promise.all(videoIds.map(async id => {
      try {
        const material = sourceCache.current.get(id) ?? (await apiClient.videos.getFissionSource(id, [])).material;
        if (active) sourceCache.current.set(id, material);
        return { id, material };
      } catch (cause) {
        return { id, error: cause instanceof Error ? cause.message : '参考视频读取失败' };
      }
    })).then(result => { if (active) setSources(result); });
    return () => { active = false; };
  }, [videoIds, sourceRetry]);

  const unavailableCount = videoIds.filter(id => {
    const material = sources.find(source => source.id === id)?.material;
    return !material || !videoReadiness(material).readyForFission;
  }).length;
  const preparing = loading || loadError || !sessionId;
  const blockers = [
    ...(loading ? ['正在读取已保存资料'] : loadError ? ['复刻资料读取失败，请重试'] : []),
    ...(!brief.imageAssetIds.length ? ['至少保存 1 张主体参考图'] : []),
    ...(!videoIds.length ? ['上传或从素材库选择至少 1 条参考视频'] : unavailableCount ? [`${unavailableCount} 条参考视频尚未就绪，请检查入库状态`] : []),
    ...(imageBusy || videoBusy ? ['素材正在保存'] : []),
    ...(videoFile ? ['所选本地视频尚未入库；请确认使用权后上传，或取消选择'] : []),
  ];

  const saveImages = async (imageAssetIds: string[], signal?: AbortSignal) => {
    if (!sessionId) return;
    const saved = await originalFissionApi.request<ProductBrief>(`recreation-sessions/${sessionId}/images`, 'PUT', { imageAssetIds }, signal);
    signal?.throwIfAborted();
    setBrief(saved);
  };

  const uploadImages = async (files: File[]) => {
    if (!sessionId || imageBusy || !files.length) return;
    setImageBusy(true); setNotice(''); setError('');
    try {
      if (brief.imageAssetIds.length + files.length > 4) throw new Error('最多上传 4 张复刻参考图');
      const uploaded = await Promise.all(files.map((file) => originalFissionApi.uploadImage(file)));
      await saveImages([...new Set([...brief.imageAssetIds, ...uploaded])]);
      setNotice(`已上传 ${files.length} 张复刻参考图`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '参考图上传失败，请重试');
    } finally { setImageBusy(false); }
  };

  const removeImage = async (assetId: string) => {
    if (imageBusy) return;
    setImageBusy(true); setError(''); setNotice('');
    try { await saveImages(brief.imageAssetIds.filter((id) => id !== assetId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '参考图移除失败，请重试'); }
    finally { setImageBusy(false); }
  };

  const uploadReferenceVideo = async () => {
    if (!sessionId || !videoFile || videoBusy) return;
    if (!rightsConfirmed) { setError('请先确认你拥有该参考视频的使用权'); return; }
    setVideoBusy(true); setNotice(''); setError('');
    try {
      const material = await apiClient.assets.uploadVideo(videoFile, null, fileTitle(videoFile), { recreationSessionId: sessionId, usageRightsConfirmed: true, referenceVideo: true });
      sourceCache.current.set(material.id, material);
      setLocalVideoIds(current => [...new Set([...current, material.id])]);
      onReferenceVideoUploaded?.(material.id);
      setVideoFile(null); setRightsConfirmed(false);
      setNotice('参考视频已入库。准备完成后可继续创作。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '参考视频上传失败，请重试');
    } finally { setVideoBusy(false); }
  };

  return <section className="recreation-prep" aria-label="复刻素材准备">
    <div className="recreation-prep-grid">
      <article className="recreation-prep-action" aria-label="主体参考图">
        <header className="recreation-prep-card-heading">
        <div className="recreation-prep-icon image"><ImagePlus size={20} aria-hidden="true" /></div>
        <div className="recreation-prep-copy"><h4>主体参考图</h4><p>1 至 4 张，作为主体外观、材质与颜色的参考。</p></div>
        <span className="recreation-prep-count">{brief.imageAssetIds.length}/4 张</span>
        </header>
        <div className="recreation-prep-image-actions" role="group" aria-label="主体参考图操作">
        <label className="btn outline recreation-upload-button" aria-disabled={imageBusy || preparing}>
          {imageBusy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ImagePlus size={15} aria-hidden="true" />}
          上传图片<input aria-label="上传复刻参考图" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={imageBusy || preparing} onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void uploadImages(files); }} />
        </label>
        <ResourcePickerButton purpose="reference-image" contextKey={sessionId} maxItems={4 - brief.imageAssetIds.length} excludedAssetIds={brief.imageAssetIds} disabled={imageBusy || preparing} onSelect={async (items, signal) => {
          const ids = [...new Set([...brief.imageAssetIds, ...items.map(item => item.assetId)])];
          if (ids.length > 4) throw new Error('最多保留 4 张复刻参考图');
          setImageBusy(true);
          try { await saveImages(ids, signal); setNotice('资源中心图片已保存为主体参考图'); }
          finally { setImageBusy(false); }
        }} />
        </div>
        <ReferenceImageOptimizer key={`${scope}:${sessionId}`} imageAssetIds={brief.imageAssetIds} disabled={imageBusy || preparing} onApply={async (assetId, sourceId) => {
          const replacing = Boolean(sourceId && brief.imageAssetIds.includes(sourceId));
          if (assetId === sourceId || brief.imageAssetIds.includes(assetId) && !replacing) return;
          if (!replacing && brief.imageAssetIds.length >= 4) throw new Error('最多保留 4 张复刻参考图，请先移除一张后再使用');
          setImageBusy(true);
          try {
            await saveImages(replacing ? [...new Set(brief.imageAssetIds.map(id => id === sourceId ? assetId : id))] : [...brief.imageAssetIds, assetId]);
            setNotice('优化后的图片已用作复刻参考图');
          } finally { setImageBusy(false); }
        }} />
        {brief.imageAssetIds.length > 0 ? <div className="recreation-image-list" aria-label="已上传复刻参考图">{brief.imageAssetIds.map((assetId, index) => <div className="recreation-image" key={assetId}>
          <img src={`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(assetId)}/content`} alt={`复刻参考图 ${index + 1}`} />
          <button type="button" className="recreation-image-remove" title={`移除复刻参考图 ${index + 1}`} aria-label={`移除复刻参考图 ${index + 1}`} disabled={imageBusy} onClick={() => void removeImage(assetId)}><X size={14} aria-hidden="true" /></button>
        </div>)}</div> : <span className="recreation-prep-state">尚未保存主体参考图</span>}
      </article>
      <article className="recreation-prep-action" aria-label="参考视频">
        <header className="recreation-prep-card-heading">
        <div className="recreation-prep-icon video"><Video size={20} aria-hidden="true" /></div>
        <div className="recreation-prep-copy"><h4>参考视频</h4><p>借鉴视频的表达与节奏，支持多条参考素材。</p></div>
        <span className="recreation-prep-count">{videoIds.length} 条</span>
        </header>
        <div className="recreation-source-switch" role="group" aria-label="参考视频来源">
          <button type="button" aria-pressed={sourceMode === 'upload'} disabled={videoBusy} onClick={() => setSourceMode('upload')}><Video size={15} aria-hidden="true" />上传视频</button>
          <button type="button" aria-pressed={sourceMode === 'library'} disabled={videoBusy} onClick={() => setSourceMode('library')}><FolderOpen size={15} aria-hidden="true" />从素材库选择</button>
        </div>
        {videoFile && <button className="btn outline small" type="button" disabled={videoBusy} onClick={() => { setVideoFile(null); setRightsConfirmed(false); }}>取消选择本地视频</button>}
        <ResourcePickerButton purpose="reference-video" recreationSessionId={sessionId} maxItems={20} disabled={videoBusy || preparing} onSelect={(items, signal) => {
          signal.throwIfAborted();
          const ids = items.flatMap(item => item.materialId ? [item.materialId] : []);
          if (ids.length !== items.length) throw new Error('参考视频登记尚未完成，请重试');
          const next = [...new Set([...videoIds, ...ids])]; setLocalVideoIds(next);
          if (onSelectedVideoIdsChange) onSelectedVideoIdsChange(next); else ids.forEach(id => onReferenceVideoUploaded?.(id));
          setNotice(`已引用 ${ids.length} 条资源中心视频`);
        }} />
        {sourceMode === 'upload' ? <>
        <label className="recreation-file-picker"><span>{videoFile ? videoFile.name : '选择 MP4 视频'}</span><input aria-label="上传爆款参考视频" type="file" accept="video/mp4" disabled={videoBusy || loading || loadError} onChange={(event) => { const file = event.target.files?.[0] ?? null; event.target.value = ''; setVideoFile(file); setRightsConfirmed(false); setNotice(''); setError(''); }} /></label>
        <label className="recreation-rights"><input type="checkbox" checked={rightsConfirmed} disabled={videoBusy || loading} onChange={(event) => setRightsConfirmed(event.target.checked)} /> 我确认拥有该视频的使用权</label>
        <button type="button" className="btn primary recreation-upload-video" disabled={preparing || !videoFile || !rightsConfirmed || videoBusy} onClick={() => void uploadReferenceVideo()}>
          {videoBusy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Video size={15} aria-hidden="true" />}{videoBusy ? '正在入库' : '上传并保存视频'}
        </button>
        </> : <button type="button" className="btn outline recreation-upload-video" disabled={loading || loadError || !sessionId || !onChooseLibrary} onClick={onChooseLibrary}><FolderOpen size={15} aria-hidden="true" />打开素材库</button>}
        {videoIds.length > 0 ? <ul className="recreation-source-list" aria-label="已选参考视频">{videoIds.map((id, index) => {
          const source = sources.find(item => item.id === id);
          const material = source?.material;
          return <li key={id}>
            {material?.previewUrl && <video controls preload="none" poster={material.coverUrl} src={material.previewUrl} aria-label={`参考视频预览 ${index + 1}`} />}
            <div><strong>{material?.title ?? `参考视频 ${index + 1}`}</strong><p>{source?.error ?? (material ? videoReadiness(material).readyForFission ? '已入库，可用于创作' : '尚未入库可用，请在素材库完成准备' : '正在读取视频…')}</p>
              {source?.error && <button className="btn outline small" type="button" onClick={() => setSourceRetry(current => current + 1)}>重试读取视频</button>}</div>
            {onSelectedVideoIdsChange && <button className="btn outline small" type="button" title="移出本次参考" aria-label={`移出参考视频 ${index + 1}`} disabled={videoBusy} onClick={() => onSelectedVideoIdsChange(videoIds.filter(value => value !== id))}><X size={14} aria-hidden="true" /></button>}
          </li>;
        })}</ul> : <span className="recreation-prep-state">尚未选择参考视频</span>}
      </article>
    </div>
    {notice && <p className="recreation-prep-notice" role="status"><CheckCircle2 size={15} aria-hidden="true" />{notice}</p>}
    {error && <p className="recreation-prep-error" role="alert">{error}{loadError && <button type="button" className="btn outline small" disabled={loading} onClick={() => setReload(current => current + 1)}>重试</button>}</p>}
    <section className="recreation-prep-summary" aria-label="素材准备状态">
      <div><h3>{blockers.length ? '素材待准备' : '素材已就绪'}</h3><p>主体参考图 {brief.imageAssetIds.length}/4 张 · 参考视频 {videoIds.length} 条</p>
        {blockers.length > 0 && <ul>{blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>}</div>
      <button type="button" className="btn primary" disabled={Boolean(blockers.length) || !sessionId || !onContinue} onClick={onContinue}>继续创作<ArrowRight size={16} aria-hidden="true" /></button>
    </section>
  </section>;
}
