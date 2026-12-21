import { archiveWorkerState, claimBuyinArchiveJob, releaseBuyinArchiveJob, skipUnavailableBuyinArchiveJob } from '../modules/buyin-video-archive.js';
import { videoBrowserLogins } from '../modules/buyin-browser-login.js';
import { downloadBuyinVideo, VideoBrowserInteractionRequired, VideoSourceUnavailable } from '../modules/buyin-video-downloader.js';
import { ingestDownloadBuffer } from '../modules/video-download-service.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { downloadPublicVideo, verifyIngestEnvironment } from '../infrastructure/video-ingest.js';
import { videoIdFromUrl } from '../infrastructure/douyin-player-media.js';
import { StorageOperationError } from '../infrastructure/storage-errors.js';
import { VideoToolError } from '../infrastructure/video-validator-environment.js';
import { BuyinMediaEnvironmentError, verifyBuyinPythonMedia } from '../infrastructure/buyin-python-media.js';

const defaults = {
  logins: videoBrowserLogins, claim: claimBuyinArchiveJob, release: releaseBuyinArchiveJob,
  download: downloadBuyinVideo, ingest: ingestDownloadBuffer,
  skipUnavailable: skipUnavailableBuyinArchiveJob,
  async verify() {
    await verifyIngestEnvironment();
    await verifyBuyinPythonMedia();
    const storage = getObjectStorage();
    if (!storage.isConfigured()) throw new Error('STORAGE_NOT_CONFIGURED');
    await storage.ensureBucket();
  },
};

export async function processNextBuyinArchive(deps: Omit<typeof defaults, 'skipUnavailable'> & {skipUnavailable?: typeof skipUnavailableBuyinArchiveJob} = defaults) {
  const sessions = deps.logins.available();
  if (!sessions.length) {
    archiveWorkerState.state = 'login_required'; archiveWorkerState.detail = '请在原视频登录入口扫码';
    return false;
  }
  // Global environment failures must not consume every video's retry budget.
  try { await deps.verify(); } catch {
    archiveWorkerState.state = 'environment_error'; archiveWorkerState.detail = '请检查 Python/httpx 下载器、对象存储、FFmpeg/FFprobe 配置和可用性';
    return false;
  }
  for (const session of sessions) {
    let login;
    try { login = deps.logins.acquire(session.workspaceId, session.actorId); } catch { continue; }
    try {
      const job = await deps.claim(session.workspaceId, session.actorId);
      if (!job) continue;
      archiveWorkerState.state = 'working'; archiveWorkerState.detail = '正在下载并校验原视频';
      try {
        const bytes = job.mode === 'direct' && job.downloadUrl
          ? await downloadPublicVideo(job.downloadUrl)
          : await deps.download(login.endpoint, job.sourceUrl);
        await deps.ingest(job, bytes, true);
        archiveWorkerState.state = 'ready'; archiveWorkerState.detail = '原视频已校验入库';
      } catch (error) {
        if (error instanceof VideoSourceUnavailable) {
          await (deps.skipUnavailable ?? skipUnavailableBuyinArchiveJob)(job);
          archiveWorkerState.state = 'ready'; archiveWorkerState.detail = '已跳过失效视频，继续处理后续任务';
          return true;
        }
        const disconnected = /(?:browser|context|connection|target).*(?:closed|disconnected)|ECONNREFUSED/i.test(error instanceof Error ? error.message : '');
        const interaction = error instanceof VideoBrowserInteractionRequired;
        const environment = error instanceof StorageOperationError || error instanceof VideoToolError || error instanceof BuyinMediaEnvironmentError;
        await deps.release(job, interaction || disconnected, error instanceof Error ? error.message : undefined, environment);
        if (interaction) deps.logins.requireInteraction(session.workspaceId, session.actorId, videoIdFromUrl(job.sourceUrl)!);
        archiveWorkerState.state = environment ? 'environment_error' : interaction || disconnected ? 'login_required' : 'retrying';
        archiveWorkerState.detail = environment ? '原视频入库环境异常，请检查存储和媒体工具；未消耗视频重试次数' : interaction || disconnected ? '请打开原视频登录入口完成登录或验证' : '单条视频失败，三次后跳过并继续下一条';
        if (disconnected) {
          login.release(); login = undefined;
          await deps.logins.invalidate(session.workspaceId, session.actorId);
        }
      }
      return true;
    } finally { login?.release(); }
  }
  archiveWorkerState.state = 'ready'; archiveWorkerState.detail = '等待原视频入库任务';
  return false;
}

export function startBuyinArchiveWorker(onError: (error: unknown) => void, processNext = processNextBuyinArchive) {
  let stopped = false, pending: Promise<void> | undefined;
  archiveWorkerState.online = true;
  const tick = () => {
    if (stopped || pending) return;
    pending = processNext().then(() => undefined).catch(error => {
      archiveWorkerState.state = 'error'; archiveWorkerState.detail = '原视频任务调度失败，后台正在重试';
      onError(error);
    }).finally(() => { pending = undefined; });
  };
  const timer = setInterval(tick, 8000); timer.unref(); tick();
  return async () => {
    stopped = true; clearInterval(timer); await pending;
    archiveWorkerState.online = false; archiveWorkerState.state = 'offline';
  };
}
