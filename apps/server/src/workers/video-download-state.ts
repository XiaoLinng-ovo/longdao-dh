export type VideoDownloadWorkerState = {
  state: 'starting' | 'ready' | 'error' | 'stopped';
  detail: string;
  online: boolean;
  lastActivityAt?: string;
};

let current: VideoDownloadWorkerState = {
  state: 'starting',
  detail: '\u6b63\u5728\u542f\u52a8\u540e\u53f0\u4e0b\u8f7d\u670d\u52a1\u3002',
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
