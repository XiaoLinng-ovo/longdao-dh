import type { VideoDownloadBatch } from './video-download-api';

export function downloadBatchState(batch: VideoDownloadBatch | null) {
  if (!batch?.jobs.length) return 'empty';
  if (batch.pausedAt && batch.jobs.some(job => !['succeeded','cancelled'].includes(job.status))) return 'paused';
  if (batch.jobs.some(job => !['succeeded', 'failed', 'cancelled'].includes(job.status))) return 'active';
  if (batch.jobs.every(job => job.status === 'succeeded')) return 'succeeded';
  if (batch.jobs.some(job => job.status === 'succeeded')) return 'partial';
  return batch.jobs.some(job => job.status === 'failed') ? 'failed' : 'cancelled';
}

export function sameDownloadSelection(left: string[], right: string[]) {
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
