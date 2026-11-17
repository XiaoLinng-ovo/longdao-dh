import { CheckCircle2, ImagePlus, LoaderCircle, Video, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/api-client';
import { apiBaseUrl } from '../../services/api-config';
import { originalFissionApi, type ProductBrief } from '../../services/fission-pipeline-api';

type Props = {
  recreationSessionId?: string;
  onSessionChange(id: string): void;
  onReferenceVideoUploaded?(videoId: string, readyForFission: boolean): void;
};

const emptyBrief = (): ProductBrief => ({ name: '复刻素材', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] });
const fileTitle = (file: File) => file.name.replace(/\.[^.]+$/, '').trim() || '本地参考短视频';

export function ProductRecreationPrep({ recreationSessionId, onSessionChange, onReferenceVideoUploaded }: Props) {
  const [sessionId, setSessionId] = useState(recreationSessionId);
  const [brief, setBrief] = useState<ProductBrief>(emptyBrief());
  const [loading, setLoading] = useState(true);
  const [imageBusy, setImageBusy] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const createdSession = useRef<Promise<string> | null>(null);
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;

  const loadSession = async () => {
    const id = recreationSessionId ?? await (createdSession.current ??= originalFissionApi
      .request<ProductBrief & { id: string }>('recreation-sessions', 'POST')
      .then((created) => created.id));
    const saved = await originalFissionApi.request<ProductBrief>(`recreation-sessions/${id}`);
    setSessionId(id);
    setBrief(saved);
    onSessionChangeRef.current(id);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void loadSession().catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : '复刻资料加载失败，请重试');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [recreationSessionId]);

  const saveImages = async (imageAssetIds: string[]) => {
    if (!sessionId) return;
    const saved = await originalFissionApi.request<ProductBrief>(`recreation-sessions/${sessionId}/images`, 'PUT', { imageAssetIds });
    setBrief(saved);
  };

  const uploadImages = async (files: File[]) => {
    if (!sessionId || imageBusy || !files.length) return;
    setImageBusy(true); setNotice(''); setError('');
    try {
      if (brief.imageAssetIds.length + files.length > 4) throw new Error('最多上传 4 张复刻参考图');
      const uploaded = await Promise.all(files.map((file) => originalFissionApi.uploadImage(file)));
      await saveImages([...brief.imageAssetIds, ...uploaded]);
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
      const readyForFission = brief.imageAssetIds.length > 0;
      onReferenceVideoUploaded?.(material.id, readyForFission);
      setVideoFile(null); setRightsConfirmed(false);
      setNotice(readyForFission ? '参考素材准备完成，正在进入裂变分析…' : '参考视频已上传，请至少上传一张参考图后再进入裂变');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '参考视频上传失败，请重试');
    } finally { setVideoBusy(false); }
  };

  return <section className="recreation-prep" aria-label="复刻素材准备">
    <div className="recreation-prep-grid">
      <article className="recreation-prep-action">
        <div className="recreation-prep-icon image"><ImagePlus size={20} aria-hidden="true" /></div>
        <div className="recreation-prep-copy"><h4>上传复刻参考图</h4><p>上传 1 至 4 张图片，锁定主体外观、材质与颜色。</p></div>
        <label className="btn outline recreation-upload-button" aria-disabled={imageBusy || loading}>
          {imageBusy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ImagePlus size={15} aria-hidden="true" />}
          上传图片<input aria-label="上传复刻参考图" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={imageBusy || loading} onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void uploadImages(files); }} />
        </label>
        {brief.imageAssetIds.length > 0 ? <div className="recreation-image-list" aria-label="已上传复刻参考图">{brief.imageAssetIds.map((assetId, index) => <div className="recreation-image" key={assetId}>
          <img src={`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(assetId)}/content`} alt={`复刻参考图 ${index + 1}`} />
          <button type="button" className="recreation-image-remove" title={`移除复刻参考图 ${index + 1}`} aria-label={`移除复刻参考图 ${index + 1}`} disabled={imageBusy} onClick={() => void removeImage(assetId)}><X size={14} aria-hidden="true" /></button>
        </div>)}</div> : <span className="recreation-prep-state">上传参考图后即可生成复刻内容</span>}
      </article>
      <article className="recreation-prep-action">
        <div className="recreation-prep-icon video"><Video size={20} aria-hidden="true" /></div>
        <div className="recreation-prep-copy"><h4>上传爆款参考视频</h4><p>上传后如已准备参考图，将直接进入裂变分析；也可从素材库另选视频。</p></div>
        <label className="recreation-file-picker"><span>{videoFile ? videoFile.name : '选择 MP4 视频'}</span><input aria-label="上传爆款参考视频" type="file" accept="video/mp4" disabled={videoBusy || loading} onChange={(event) => { const file = event.target.files?.[0] ?? null; event.target.value = ''; setVideoFile(file); setNotice(''); setError(''); }} /></label>
        <label className="recreation-rights"><input type="checkbox" checked={rightsConfirmed} disabled={videoBusy || loading} onChange={(event) => setRightsConfirmed(event.target.checked)} /> 我确认拥有该视频的使用权</label>
        <button type="button" className="btn primary recreation-upload-video" disabled={!sessionId || !videoFile || !rightsConfirmed || videoBusy || loading} onClick={() => void uploadReferenceVideo()}>
          {videoBusy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Video size={15} aria-hidden="true" />}{videoBusy ? '正在入库' : '上传并进入裂变'}
        </button>
      </article>
    </div>
    {notice && <p className="recreation-prep-notice" role="status"><CheckCircle2 size={15} aria-hidden="true" />{notice}</p>}
    {error && <p className="recreation-prep-error" role="alert">{error}<button type="button" className="btn outline small" disabled={loading} onClick={() => { setLoading(true); setError(''); void loadSession().catch((cause) => setError(cause instanceof Error ? cause.message : '复刻资料加载失败，请重试')).finally(() => setLoading(false)); }}>重试</button></p>}
  </section>;
}
