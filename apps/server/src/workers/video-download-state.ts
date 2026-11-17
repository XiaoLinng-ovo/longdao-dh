export type VideoDownloadWorkerState = {
  state: 'starting' | 'ready' | 'error' | 'stopped';
  detail: string;
  online: boolean;
  lastActivityAt?: string;
};

let current: VideoDownloadWorkerState = {
  state: 'stopped',
  detail: '后台下载执行器尚未启动，请联系管理员启动下载服务，或补传原视频。',
  online: false,
};

export function setVideoDownloadWorkerState(next: VideoDownloadWorkerState) {
  current = next;
}

export function getVideoDownloadWorkerState(): VideoDownloadWorkerState {
  return { ...current };
}

export function touchVideoDownloadWorker() {
  current = { ...current, lastActivityAt: new Date().toISOString() };
}
