import { describe, expect, it, vi } from 'vitest';
import { createVideoPreviewApi } from './video-preview-api';

const response = (data: unknown, ok = true) => ({ ok, json: async () => ok ? { data } : { error: { message: data } } }) as Response;
const preview = { materialId: 'stored', previewUrl: 'https://storage.example/play', expiresAt: '2026-10-16' };

describe('video preview upload API', () => {
  it('reuses an existing resource with identity and rights confirmations without uploading', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job' }] }))
      .mockResolvedValueOnce(response({ ready: true })).mockResolvedValueOnce(response({})).mockResolvedValueOnce(response(preview));
    expect(await createVideoPreviewApi('', fetcher).reuse('source', ['product'], 'resource')).toEqual(preview);
    expect(fetcher.mock.calls[1][0]).toBe('/api/v1/video-downloads/batch/jobs/job/reuse');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ resourceId: 'resource', originalConfirmed: true, rightsConfirmed: true });
    expect(fetcher.mock.calls.every(([, options]) => options.method !== 'PUT')).toBe(true);
  });
  it('cleans up a rejected resource reuse and keeps the original error', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job' }] }))
      .mockResolvedValueOnce(response('资源无权访问', false)).mockResolvedValueOnce(response({}));
    await expect(createVideoPreviewApi('', fetcher).reuse('source', [], 'resource')).rejects.toThrow('资源无权访问');
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe('/api/v1/video-downloads/batch/cancel');
  });
  it('resolves an already completed source without overwriting it on a retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', ready: true, jobs: [{ id: 'job' }] }))
      .mockResolvedValueOnce(response({})).mockResolvedValueOnce(response(preview));
    await expect(createVideoPreviewApi('', fetcher).reuse('source', [], 'resource')).resolves.toEqual(preview);
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/reuse'))).toBe(false);
  });
  it('resolves protected playback routes without exposing the storage endpoint', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ ...preview, previewUrl: '/api/v1/video-materials/stored/media' }));
    expect((await createVideoPreviewApi('https://platform.test/', fetcher).resolve('source'))?.previewUrl)
      .toBe('https://platform.test/api/v1/video-materials/stored/media');
  });
  it('resolves persistent cover routes against the configured API origin', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ ...preview, coverUrl: '/api/v1/video-materials/stored/cover' }));
    expect(await createVideoPreviewApi('http://localhost:4000/', fetcher).resolve('source')).toEqual({
      ...preview, coverUrl: 'http://localhost:4000/api/v1/video-materials/stored/cover',
    });
  });
  it('uploads bytes, validates, acknowledges and resolves the original source without selecting fission inputs', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job' }] }))
      .mockResolvedValueOnce(response({ url: 'https://storage.example/upload', token: 'lease' }))
      .mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response({ ready: true, jobs: [{ materialId: 'stored' }] }))
      .mockResolvedValueOnce(response({ id: 'batch' })).mockResolvedValueOnce(response(preview));
    const phase = vi.fn(); const file = new File(['video'], 'local.mp4');
    expect(await createVideoPreviewApi('', fetcher).upload('source', ['product'], file, phase)).toEqual(preview);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ sourceId: 'source', productIds: ['product'] });
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-materials/preview-upload');
    expect(fetcher.mock.calls[2]).toEqual(['https://storage.example/upload', { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: file }]);
    expect(fetcher.mock.calls[4][0]).toContain('/acknowledge');
    expect(JSON.parse(fetcher.mock.calls[5][1].body)).toEqual({ sourceId: 'source' });
    expect(phase.mock.calls).toEqual([['uploading'], ['verifying']]);
  });

  it('creates an isolated preview download, waits for background ingest, then resolves the stored video', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job', status: 'queued', attempts: 0 }] }))
      .mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job', status: 'succeeded', attempts: 0 }] }))
      .mockResolvedValueOnce(response({ id: 'batch' })).mockResolvedValueOnce(response(preview));
    const progress = vi.fn();
    const downloading = createVideoPreviewApi('', fetcher).download('source', ['product'], progress);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(downloading).resolves.toEqual(preview);
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-materials/preview-download');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ sourceId: 'source', productIds: ['product'] });
    expect(fetcher.mock.calls[1][0]).toBe('/api/v1/video-downloads/batch');
    expect(fetcher.mock.calls[2][0]).toBe('/api/v1/video-downloads/batch/acknowledge');
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ batchId: 'batch', jobId: 'job', status: 'queued', attempts: 0 }));
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ batchId: 'batch', jobId: 'job', status: 'succeeded' }));
  });

  it('keeps queue, browser, download and validation stages distinct while polling', async () => {
    vi.useFakeTimers();
    const agent = { state: 'ready', detail: '专用浏览器在线', online: true, lastHeartbeatAt: '2026-10-16T15:59:59Z' };
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', browserAgent: agent, jobs: [{ id: 'job', status: 'awaiting_rpa', attempts: 0 }] }))
      .mockResolvedValueOnce(response({ id: 'batch', browserAgent: agent, jobs: [{ id: 'job', status: 'downloading', attempts: 1 }] }))
      .mockResolvedValueOnce(response({ id: 'batch', browserAgent: agent, jobs: [{ id: 'job', status: 'verifying', attempts: 1 }] }))
      .mockResolvedValueOnce(response({ id: 'batch', browserAgent: agent, jobs: [{ id: 'job', status: 'succeeded', attempts: 1, materialId: 'stored' }] }))
      .mockResolvedValueOnce(response({ id: 'batch' })).mockResolvedValueOnce(response(preview));
    const progress = vi.fn();
    const downloading = createVideoPreviewApi('', fetcher).download('source', ['product'], progress);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(downloading).resolves.toEqual(preview);
    expect(progress.mock.calls.map(([value]) => value.status)).toEqual(['awaiting_rpa', 'downloading', 'verifying', 'succeeded']);
    expect(progress.mock.calls[1][0]).toMatchObject({ attempts: 1, browserAgent: agent });
  });

  it('restores an existing preview download without creating a second batch', async () => {
    const progress = vi.fn();
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', browserAgent: { state: 'ready', detail: '在线', online: true }, jobs: [{ id: 'job', status: 'succeeded', attempts: 1 }] }))
      .mockResolvedValueOnce(response({ id: 'batch' })).mockResolvedValueOnce(response(preview));
    await expect(createVideoPreviewApi('', fetcher).resumeDownload('source', progress)).resolves.toEqual(preview);
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-materials/preview-download-progress');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ sourceId: 'source' });
    expect(fetcher.mock.calls.some(([url]) => url === '/api/v1/video-materials/preview-download')).toBe(false);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ batchId: 'batch', jobId: 'job', status: 'succeeded' }));
  });

  it('cleans up failed preview-only uploads and reports the validation error', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'batch', jobs: [{ id: 'job' }] }))
      .mockResolvedValueOnce(response({ url: 'https://storage.example/upload', token: 'lease' }))
      .mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response('视频损坏', false))
      .mockResolvedValueOnce(response({})).mockResolvedValueOnce(response({}));
    await expect(createVideoPreviewApi('', fetcher).upload('source', ['product'], new File(['bad'], 'bad.mp4'), vi.fn())).rejects.toThrow('视频损坏');
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe('/api/v1/video-downloads/batch/cancel');
  });

  it('rejects invalid sizes before creating persistent jobs', async () => {
    const fetcher = vi.fn();
    await expect(createVideoPreviewApi('', fetcher).upload('source', [], new File([], 'empty.mp4'), vi.fn())).rejects.toThrow('250MB');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses authenticated requests and supports cancelling obsolete preview lookups', async () => {
    const fetcher = vi.fn().mockResolvedValue(response(null)); const controller = new AbortController();
    await createVideoPreviewApi('http://localhost:4000/', fetcher).resolve('source', controller.signal);
    expect(fetcher).toHaveBeenCalledWith('http://localhost:4000/api/v1/video-materials/preview', expect.objectContaining({ credentials: 'include', signal: controller.signal, body: JSON.stringify({ sourceId: 'source' }) }));
  });
});
