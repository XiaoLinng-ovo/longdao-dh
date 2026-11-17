import { describe, expect, it } from 'vitest';
import { downloadBatchState, sameDownloadSelection } from './video-download-state';
import type { DownloadStatus, VideoDownloadBatch } from './video-download-api';

describe('download batch lifecycle', () => {
  it.each([
    [[], 'empty'], [['failed'], 'failed'], [['cancelled'], 'cancelled'],
    [['succeeded'], 'succeeded'], [['failed', 'succeeded'], 'partial'],
    [['failed', 'queued'], 'active'], [['failed', 'verifying'], 'active'],
    [['cancelled', 'awaiting_rpa'], 'active'], [['succeeded', 'uploading'], 'active'],
  ] as [DownloadStatus[], string][])('classifies %j as %s independently of ready', (statuses, expected) => {
    expect(downloadBatchState({ ready: false, jobs: statuses.map(status => ({ status })) } as VideoDownloadBatch)).toBe(expected);
  });
  it('treats null as empty and normalizes identity sets', () => {
    expect(downloadBatchState(null)).toBe('empty');
    expect(sameDownloadSelection(['b', 'a', 'a'], ['a', 'b'])).toBe(true);
    expect(sameDownloadSelection(['a'], ['a', 'b'])).toBe(false);
  });
});
