import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { VideoMaterial } from '../../features/workspace/types';
import { apiMode } from '../../services/api-config';
import type { DownloadStatus } from '../../services/video-download-api';
import { videoReadiness } from '../../services/video-readiness';
import { videoPreviewApi, type VideoPreviewApi, type VideoPreviewDownloadProgress, type VideoUploadPhase } from '../../services/video-preview-api';
import { ResourcePickerButton } from '../../components/ResourcePickerButton';

const defaultApi = apiMode === 'server' ? videoPreviewApi : null;
const directMediaPattern = /\.(mp4|webm|ogg|mov|m4v)(?:[?#].*)?$/i;
type PreviewState = 'loading' | 'empty' | 'ready' | 'error' | VideoUploadPhase;
type FloatingPosition = { left: number; top: number };

const downloadLabels: Record<DownloadStatus, string> = {
  queued: '等待后台领取任务',
  awaiting_rpa: '等待专用浏览器领取任务',
  downloading: '专用浏览器正在下载原视频',
  uploading: '原视频已下载，正在上传素材库',
  verifying: '正在校验视频完整性与可读性',
  succeeded: '原视频已入库',
  failed: '原视频下载失败',
  cancelled: '下载任务已取消',
};

function formatElapsed(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${seconds % 60} 秒`;
}

function formatHeartbeat(value: string | null | undefined, now: number) {
  if (!value) return '暂无心跳时间';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '心跳时间未知';
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds} 秒前`;
  return `${Math.floor(seconds / 60)} 分钟前`;
}

interface Props {
  video: VideoMaterial;
  onClose(): void;
  previewApi?: VideoPreviewApi | null;
}

export function VideoPreviewModal({ video, onClose, previewApi = defaultApi }: Props) {
  const [minimized, setMinimized] = useState(false);
  const [position, setPosition] = useState<FloatingPosition | null>(null);
  const [state, setState] = useState<PreviewState>('loading');
  const [mediaUrl, setMediaUrl] = useState('');
  const [ingestedSourceId, setIngestedSourceId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [coverUrl, setCoverUrl] = useState(video.coverUrl);
  const [error, setError] = useFailureState('视频素材操作', true);
  const [downloadProgress, setDownloadProgress] = useState<VideoPreviewDownloadProgress | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginMessage, setLoginMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const operation = useRef(0);
  const uploadLock = useRef(false);
  const downloadStartedAt = useRef(0);
  const recoveryAttempts = useRef(0);
  const resume = useRef<{ time: number; paused: boolean } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLElement>(null);
  const drag = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const busy = state === 'downloading' || state === 'uploading' || state === 'verifying';
  const originalUrl = video.originalSourceUrl || (!video.previewUrl ? video.sourceUrl : undefined);
  const fallbackMedia = video.previewUrl || (video.sourceUrl && directMediaPattern.test(video.sourceUrl) ? video.sourceUrl : '');
  const heartbeatSeconds = downloadProgress?.browserAgent?.lastHeartbeatAt
    ? Math.max(0, Math.floor((clock - Date.parse(downloadProgress.browserAgent.lastHeartbeatAt)) / 1000))
    : null;
  const heartbeatStale = heartbeatSeconds !== null && Number.isFinite(heartbeatSeconds) && heartbeatSeconds > 30;
  const browserOnline = Boolean(downloadProgress?.browserAgent?.online && !heartbeatStale);
  const loginRequired = Boolean(browserOnline && downloadProgress && state === 'error' && (
    downloadProgress.browserAgent?.state === 'login_required'
    || /登录态已失效|需要重新登录抖音|需要登录后继续|请先登录|扫码登录|login required|sign in/i.test(`${error} ${downloadProgress.browserAgent?.detail ?? ''}`)
  ));

  useEffect(() => {
    if (!busy && !downloadProgress) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy, Boolean(downloadProgress)]);

  function constrainPosition(left: number, top: number): FloatingPosition {
    const bounds = preview.current?.getBoundingClientRect();
    if (!bounds) return { left, top };
    return {
      left: Math.min(Math.max(0, left), Math.max(0, window.innerWidth - bounds.width)),
      top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - bounds.height)),
    };
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const bounds = preview.current?.getBoundingClientRect();
    if (!bounds) return;
    drag.current = { offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top };
    setPosition({ left: bounds.left, top: bounds.top });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    setPosition(constrainPosition(event.clientX - drag.current.offsetX, event.clientY - drag.current.offsetY));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  useEffect(() => {
    const current = ++operation.current;
    const controller = new AbortController();
    setError('');
    setMediaUrl('');
    setExpiresAt(0);
    setDownloadProgress(null);
    setLoginMessage('');
    setState('loading');
    if (!previewApi) {
      setMediaUrl(fallbackMedia);
      setState(fallbackMedia ? 'ready' : 'empty');
    } else {
      void (async () => {
        try {
          const result = await previewApi.resolve(video.id, controller.signal);
          if (operation.current !== current) return;
          if (result) {
            setMediaUrl(result.previewUrl);
            setExpiresAt(Date.parse(result.expiresAt));
            setCoverUrl(result.coverUrl || video.coverUrl);
            setState('ready');
            return;
          }
          if (video.assetId) {
            setError('素材有上传记录，但暂时无法读取视频文件，请检查存储服务后刷新，无需重复上传。');
            setState('error');
            return;
          }
          const recovered = await previewApi.resumeDownload(video.id, (progress) => {
            if (operation.current !== current) return;
            setDownloadProgress(progress);
            setState(progress.status === 'uploading' ? 'uploading' : progress.status === 'verifying' ? 'verifying' : 'downloading');
          }, controller.signal);
          if (operation.current !== current) return;
          if (!recovered) {
            setState('empty');
            return;
          }
          setMediaUrl(recovered.previewUrl);
          setIngestedSourceId(video.id);
          setExpiresAt(Date.parse(recovered.expiresAt));
          setCoverUrl(recovered.coverUrl || video.coverUrl);
          recoveryAttempts.current = 0;
          setState('ready');
        } catch (reason) {
          if (operation.current !== current) return;
          setError(reason instanceof Error ? reason.message : '无法获取视频文件');
          setState('error');
        }
      })();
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
    setDownloadProgress(null);
    setLoginMessage('');
    setState('uploading');
    try {
      const productIds = video.matchedProductIds?.length ? video.matchedProductIds : video.productId ? [video.productId] : [];
      const result = await previewApi.upload(video.id, productIds, file, (phase) => {
        if (operation.current === current) setState(phase);
      });
      if (operation.current !== current) return;
      setMediaUrl(result.previewUrl);
      setIngestedSourceId(video.id);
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

  async function reuse(resourceId: string, signal: AbortSignal) {
    if (!previewApi?.reuse || uploadLock.current) throw new Error('视频正在处理中，请稍后重试');
    signal.throwIfAborted(); uploadLock.current = true;
    const current = ++operation.current;
    setError(''); setMediaUrl(''); setDownloadProgress(null); setLoginMessage(''); setState('verifying');
    try {
      const productIds = video.matchedProductIds?.length ? video.matchedProductIds : video.productId ? [video.productId] : [];
      const result = await previewApi.reuse(video.id, productIds, resourceId);
      if (operation.current !== current || signal.aborted) return;
      setMediaUrl(result.previewUrl); setIngestedSourceId(video.id); setExpiresAt(Date.parse(result.expiresAt));
      setCoverUrl(result.coverUrl || video.coverUrl); recoveryAttempts.current = 0; setState('ready');
    } catch (reason) {
      if (operation.current === current && !signal.aborted) { setError(reason instanceof Error ? reason.message : '视频引用失败'); setState('error'); }
      throw reason;
    } finally { uploadLock.current = false; }
  }

  async function download() {
    if (!previewApi || uploadLock.current) return;
    uploadLock.current = true;
    downloadStartedAt.current = Date.now();
    setClock(downloadStartedAt.current);
    const current = ++operation.current;
    setError('');
    setMediaUrl('');
    setDownloadProgress(null);
    setLoginMessage('');
    setState('downloading');
    try {
      const productIds = video.matchedProductIds?.length ? video.matchedProductIds : video.productId ? [video.productId] : [];
      const result = await previewApi.download(video.id, productIds, (progress) => {
        if (operation.current !== current) return;
        setDownloadProgress(progress);
        setState(progress.status === 'uploading' ? 'uploading' : progress.status === 'verifying' ? 'verifying' : 'downloading');
      });
      if (operation.current !== current) return;
      setMediaUrl(result.previewUrl);
      setIngestedSourceId(video.id);
      setExpiresAt(Date.parse(result.expiresAt));
      setCoverUrl(result.coverUrl || video.coverUrl);
      recoveryAttempts.current = 0;
      setState('ready');
    } catch (reason) {
      if (operation.current !== current) return;
      setError(reason instanceof Error ? reason.message : '原视频下载失败，请重试');
      setState('error');
    } finally {
      uploadLock.current = false;
    }
  }

  async function openBrowserLogin() {
    if (!previewApi || !downloadProgress || loginBusy) return;
    setLoginBusy(true);
    setError('');
    setLoginMessage('');
    try {
      await previewApi.openBrowserLogin(downloadProgress.batchId);
      setLoginMessage('专用浏览器已打开。请完成抖音登录后回到这里点击“登录完成，继续下载”。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法打开专用浏览器，请稍后重试');
    } finally {
      setLoginBusy(false);
    }
  }

  async function continueBrowserDownload() {
    if (!previewApi || !downloadProgress || loginBusy) return;
    const batchId = downloadProgress.batchId;
    const current = ++operation.current;
    downloadStartedAt.current = Date.now();
    setClock(downloadStartedAt.current);
    setLoginBusy(true);
    setError('');
    setLoginMessage('');
    setState('downloading');
    try {
      const result = await previewApi.continueBrowserDownload(video.id, batchId, (progress) => {
        if (operation.current !== current) return;
        setDownloadProgress(progress);
        setState(progress.status === 'uploading' ? 'uploading' : progress.status === 'verifying' ? 'verifying' : 'downloading');
      });
      if (operation.current !== current) return;
      setMediaUrl(result.previewUrl);
      setIngestedSourceId(video.id);
      setExpiresAt(Date.parse(result.expiresAt));
      setCoverUrl(result.coverUrl || video.coverUrl);
      recoveryAttempts.current = 0;
      setState('ready');
    } catch (reason) {
      if (operation.current !== current) return;
      setError(reason instanceof Error ? reason.message : '继续下载失败，请稍后重试');
      setState('error');
    } finally {
      setLoginBusy(false);
    }
  }

  const downloadStage = downloadProgress ? downloadLabels[downloadProgress.status] : '正在创建下载任务';
  const liveElapsedMs = downloadProgress
    ? Math.max(downloadProgress.elapsedMs, downloadStartedAt.current ? clock - downloadStartedAt.current : 0)
    : 0;
  const downloadFailed = state === 'error' && downloadProgress?.status === 'failed';
  const downloadCancelled = state === 'error' && downloadProgress?.status === 'cancelled';
  const status = state === 'loading' ? '正在查找已入库视频…'
    : state === 'downloading' ? `${downloadStage}…`
      : state === 'uploading' ? '正在上传视频…'
      : state === 'verifying' ? '正在校验视频并归档…'
        : state === 'error' ? downloadCancelled ? '下载任务已取消' : downloadFailed ? '原视频下载失败' : '视频暂时无法播放'
          : '已采集原视频链接，尚未下载';
  const progressDetail = state === 'downloading' && downloadProgress
    ? `已等待 ${formatElapsed(liveElapsedMs)} · 第 ${Math.max(1, downloadProgress.attempts)} 次尝试 · 状态每秒自动更新`
    : undefined;

  return (
    <aside ref={preview} className={`floating-video-preview ${minimized ? 'is-minimized' : ''}`} style={position ? { left: position.left, top: position.top, right: 'auto', bottom: 'auto' } : undefined} role="dialog" aria-modal="false" aria-label={`预览：${video.title}`}>
      <div className="floating-video-preview__header" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} data-testid="video.preview.drag-handle">
        <div className="floating-video-preview__heading">
          <span className="floating-video-preview__eyebrow">{state === 'ready' ? (ingestedSourceId === video.id || video.ingestState === 'workspace_ready' ? '平台视频 · 本空间已入库' : videoReadiness({ ...video, previewUrl: mediaUrl }).label) : '视频预览'}</span>
          <strong title={video.title}>{video.title}</strong>
        </div>
        <div className="floating-video-preview__actions" onPointerDown={(event) => event.stopPropagation()}>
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
              {state === 'loading' || busy ? <OperationProgress title={status} detail={progressDetail} /> : <>
                <span className="preview-state-icon" aria-hidden="true">{state === 'error' ? '!' : '▷'}</span>
                <strong role="status" aria-live="polite">{status}</strong>
              </>}
              {error && <p role="alert">{error}</p>}
              {loginMessage && <p data-testid="video.preview.login-message">{loginMessage}</p>}
              {loginRequired && <div className="preview-login-action" data-testid="video.preview.login-required">
                <strong>专用浏览器需要重新登录抖音</strong>
                <p>{downloadProgress?.browserAgent?.detail || '登录态已失效，请在专用浏览器完成登录后继续当前任务。'}</p>
                <div>
                  <button className="btn outline small" type="button" disabled={loginBusy} onClick={() => void openBrowserLogin()}>打开专用浏览器登录</button>
                  <button className="btn primary small" type="button" disabled={loginBusy} onClick={() => void continueBrowserDownload()}>{loginBusy ? '正在恢复…' : '登录完成，继续下载'}</button>
                </div>
              </div>}
              {downloadProgress && !loginRequired && <div className="preview-download-detail" data-testid="video.preview.download-status">
                <div><span>当前阶段</span><strong>{downloadLabels[downloadProgress.status]}</strong></div>
                <div><span>任务耗时</span><strong>已等待 {formatElapsed(liveElapsedMs)} · 尝试 {Math.max(1, downloadProgress.attempts)} 次</strong></div>
                {downloadProgress.browserAgent && <div><span>专用浏览器</span><strong>{downloadProgress.browserAgent.online && !heartbeatStale ? '在线 · ' : '未连接 · 上次暂停原因：'}{downloadProgress.browserAgent.detail}</strong><small>{downloadProgress.browserAgent.online && !heartbeatStale ? '浏览器心跳持续更新，任务可以由它领取。' : '任务会保持等待；启动专用浏览器下载服务后会自动继续。'}<br />最近心跳：{formatHeartbeat(downloadProgress.browserAgent.lastHeartbeatAt, clock)}{heartbeatStale ? '（超过 30 秒未更新，已按离线显示）' : ''}</small></div>}
                <small>任务编号：{downloadProgress.jobId.slice(0, 8)}</small>
              </div>}
              {!busy && state !== 'loading' && !loginRequired && !downloadProgress && <button className="btn outline small" type="button" onClick={() => setReload((value) => value + 1)} data-testid="video.preview.retry">↻ 刷新播放地址</button>}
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
            {previewApi && state !== 'ready' && <>
              {originalUrl && <button className="btn primary small" type="button" disabled={busy || state === 'loading'} onClick={() => void download()} data-testid="video.preview.download">↓ {busy ? '入库中…' : '下载原视频'}</button>}
              <input ref={input} type="file" accept="video/*,.mp4,.mov,.m4v,.webm" hidden aria-label="上传本地原视频" data-testid="video.preview.upload.input" disabled={busy || state === 'loading'} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void upload(file);
              }} />
              <button className="btn outline small" type="button" disabled={busy || state === 'loading'} onClick={() => input.current?.click()} data-testid="video.preview.upload">↑ {busy ? '入库中…' : '上传本地视频'}</button>
              <ResourcePickerButton purpose="original-video" contextKey={video.id} originalTitle={video.title} disabled={busy || state === 'loading'} onSelect={(items, signal) => reuse(items[0].resourceId, signal)} />
            </>}
            {state === 'ready' && <button className="icon-button" type="button" aria-label="刷新播放地址" title="刷新播放地址" data-testid="video.preview.retry" onClick={() => setReload((value) => value + 1)}>↻</button>}
          </div>
        </div>
      </>}
    </aside>
  );
}
