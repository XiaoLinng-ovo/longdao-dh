import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState } from 'react';
import type { VideoMaterial } from '../../features/workspace/types';
import { apiMode } from '../../services/api-config';
import { videoPreviewApi, type VideoPreviewApi, type VideoUploadPhase } from '../../services/video-preview-api';

const defaultApi = apiMode === 'server' ? videoPreviewApi : null;
const directMediaPattern = /\.(mp4|webm|ogg|mov|m4v)(?:[?#].*)?$/i;
type PreviewState = 'loading' | 'empty' | 'ready' | 'error' | VideoUploadPhase;

interface Props {
  video: VideoMaterial;
  onClose(): void;
  previewApi?: VideoPreviewApi | null;
}

export function VideoPreviewModal({ video, onClose, previewApi = defaultApi }: Props) {
  const [minimized, setMinimized] = useState(false);
  const [state, setState] = useState<PreviewState>('loading');
  const [mediaUrl, setMediaUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [coverUrl, setCoverUrl] = useState(video.coverUrl);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const operation = useRef(0);
  const uploadLock = useRef(false);
  const recoveryAttempts = useRef(0);
  const resume = useRef<{ time: number; paused: boolean } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = state === 'uploading' || state === 'verifying';
  const originalUrl = video.originalSourceUrl || (!video.previewUrl ? video.sourceUrl : undefined);
  const fallbackMedia = video.previewUrl || (video.sourceUrl && directMediaPattern.test(video.sourceUrl) ? video.sourceUrl : '');

  useEffect(() => {
    const current = ++operation.current;
    const controller = new AbortController();
    setError('');
    setMediaUrl('');
    setExpiresAt(0);
    setState('loading');
    if (!previewApi) {
      setMediaUrl(fallbackMedia);
      setState(fallbackMedia ? 'ready' : 'empty');
    } else {
      previewApi.resolve(video.id, controller.signal).then((result) => {
        if (operation.current !== current) return;
        setMediaUrl(result?.previewUrl ?? '');
        setExpiresAt(result ? Date.parse(result.expiresAt) : 0);
        setCoverUrl(result?.coverUrl || video.coverUrl);
        if (!result && video.assetId) {
          setError('素材有上传记录，但暂时无法读取视频文件，请检查存储服务后刷新，无需重复上传。');
          setState('error');
        } else setState(result ? 'ready' : 'empty');
      }).catch((reason: unknown) => {
        if (operation.current !== current) return;
        setError(reason instanceof Error ? reason.message : '无法获取视频文件');
        setState('error');
      });
    }
    return () => { operation.current++; controller.abort(); };
  }, [video.id, video.assetId, previewApi, fallbackMedia, reload]);

  useEffect(() => {
    recoveryAttempts.current = 0;
    resume.current = null;
  }, [video.id]);

  useEffect(() => {
    if (!previewApi || busy || state === 'empty' || state === 'loading') return;
    const refresh = () => {
      if (player.current) resume.current = { time: player.current.currentTime, paused: player.current.paused };
      setReload(value => value + 1);
    };
    const recovered = () => {
      if (state === 'error' || (expiresAt > 0 && Date.now() >= expiresAt - 30000)) refresh();
    };
    const visible = () => { if (document.visibilityState === 'visible') recovered(); };
    let timer: number | undefined;
    if (state === 'error' && recoveryAttempts.current < 2) {
      recoveryAttempts.current++;
      timer = window.setTimeout(refresh, recoveryAttempts.current * 1000);
    } else if (state === 'ready' && expiresAt > Date.now()) {
      timer = window.setTimeout(refresh, Math.max(1000, expiresAt - Date.now() - 30000));
    }
    window.addEventListener('online', recovered);
    window.addEventListener('focus', recovered);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', recovered);
      window.removeEventListener('focus', recovered);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [previewApi, busy, state, expiresAt]);

  async function upload(file: File) {
    if (!previewApi || uploadLock.current) return;
    uploadLock.current = true;
    const current = ++operation.current;
    setError('');
    setMediaUrl('');
    setState('uploading');
    try {
      const productIds = video.matchedProductIds?.length ? video.matchedProductIds : video.productId ? [video.productId] : [];
      const result = await previewApi.upload(video.id, productIds, file, (phase) => {
        if (operation.current === current) setState(phase);
      });
      if (operation.current !== current) return;
      setMediaUrl(result.previewUrl);
      setExpiresAt(Date.parse(result.expiresAt));
      setCoverUrl(result.coverUrl || video.coverUrl);
      recoveryAttempts.current = 0;
      setState('ready');
    } catch (reason) {
      if (operation.current !== current) return;
      setError(reason instanceof Error ? reason.message : '视频上传失败，请重试');
      setState('error');
    } finally {
      uploadLock.current = false;
    }
  }

  const status = state === 'loading' ? '正在查找已入库视频…'
    : state === 'uploading' ? '正在上传视频…'
      : state === 'verifying' ? '正在校验视频并归档…'
        : state === 'error' ? '视频暂时无法播放'
          : '该素材尚未上传视频文件';

  return (
    <aside className={`floating-video-preview ${minimized ? 'is-minimized' : ''}`} role="dialog" aria-modal="false" aria-label={`预览：${video.title}`}>
      <div className="floating-video-preview__header">
        <div className="floating-video-preview__heading">
          <span className="floating-video-preview__eyebrow">{state === 'ready' ? '平台视频 · 已入库' : '视频预览'}</span>
          <strong title={video.title}>{video.title}</strong>
        </div>
        <div className="floating-video-preview__actions">
          <button className="icon-button" type="button" onClick={() => setMinimized((value) => !value)} aria-label={minimized ? '展开预览' : '最小化预览'} title={minimized ? '展开预览' : '最小化预览'} data-testid="video.preview.minimize">{minimized ? '□' : '−'}</button>
          <button className="icon-button" type="button" disabled={busy} onClick={onClose} aria-label="关闭预览" title={busy ? '视频入库中' : '关闭预览'} data-testid="video.preview.close">×</button>
        </div>
      </div>
      {!minimized && <>

        <div className="floating-video-preview__stage" aria-busy={state === 'loading' || busy}>
          {state === 'ready' ? (
            <video ref={player} key={`${mediaUrl}:${reload}`} controls autoPlay={!resume.current?.paused} playsInline preload="metadata" src={mediaUrl} poster={coverUrl} data-testid="video.preview.media" onLoadedMetadata={(event) => {
              if (resume.current) {
                event.currentTarget.currentTime = Math.min(resume.current.time, event.currentTarget.duration || resume.current.time);
                if (resume.current.paused) event.currentTarget.pause();
                resume.current = null;
              }
            }} onPlaying={() => { recoveryAttempts.current = 0; }} onError={(event) => {
              resume.current = { time: event.currentTarget.currentTime, paused: event.currentTarget.paused };
              setError('播放地址已过期、文件不可用或浏览器无法解码，请刷新播放地址重试。');
              setState('error');
            }} />
          ) : (
            <div className="floating-video-preview__empty" data-testid="video.preview.empty">
              {state === 'loading' || busy ? <OperationProgress title={status} /> : <>
                <span className="preview-state-icon" aria-hidden="true">{state === 'error' ? '!' : '▷'}</span>
                <strong role="status" aria-live="polite">{status}</strong>
              </>}
              {error && <p role="alert">{error}</p>}
              {!busy && state !== 'loading' && <button className="btn outline small" type="button" onClick={() => setReload((value) => value + 1)} data-testid="video.preview.retry">↻ 刷新播放地址</button>}
            </div>
          )}
        </div>
        <div className="floating-video-preview__body">
          <div className="floating-video-preview__meta"><span>{video.creatorName}</span><span>{video.platform}</span><span>{video.views.toLocaleString()} 播放</span></div>
          {video.productName && <p className="floating-video-preview__product" title={video.productName}>商品：{video.productName}</p>}
          {video.score !== undefined && <p>素材评分：{video.score}</p>}
          {video.copyrightStatus && <p>版权状态：{video.copyrightStatus === 'safe' ? '安全' : video.copyrightStatus === 'review' ? '需确认' : video.copyrightStatus === 'risk' ? '版权风险' : '未检测'}{video.copyrightHint ? ` · ${video.copyrightHint}` : ''}</p>}
          <div className="floating-video-preview__footer">
            {originalUrl && <a className="btn outline small" href={originalUrl} target="_blank" rel="noreferrer" data-testid="video.preview.external.footer">打开原视频 ↗</a>}
            {previewApi && <>
              <input ref={input} type="file" accept="video/*,.mp4,.mov,.m4v,.webm" hidden aria-label="上传本地原视频" data-testid="video.preview.upload.input" disabled={busy || state === 'loading'} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void upload(file);
              }} />
              <button className="btn primary small" type="button" disabled={busy || state === 'loading'} onClick={() => input.current?.click()} data-testid="video.preview.upload">↑ {busy ? '入库中…' : state === 'ready' ? '重新上传' : '上传本地视频'}</button>
            </>}
            {state === 'ready' && <button className="icon-button" type="button" aria-label="刷新播放地址" title="刷新播放地址" data-testid="video.preview.retry" onClick={() => setReload((value) => value + 1)}>↻</button>}
          </div>
        </div>
      </>}
    </aside>
  );
}
