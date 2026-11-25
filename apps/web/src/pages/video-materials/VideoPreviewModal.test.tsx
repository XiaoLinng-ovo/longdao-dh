import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoPreviewModal } from './VideoPreviewModal';
import type { VideoMaterial } from '../../features/workspace/types';
import type { VideoPreviewApi, VideoPreviewDownloadProgress, VideoPreviewSource, VideoUploadPhase } from '../../services/video-preview-api';
vi.mock('../../components/ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../../test/resource-picker-double')).ResourcePickerButtonDouble }));

const video: VideoMaterial = { id: 'source-a', productId: 'product-a', title: '采集原视频', creatorName: '达人', platform: '抖音', views: 2000, conversionRate: 5, durationSeconds: 20, sourceUrl: 'https://www.douyin.com/video/123' };
const media: VideoPreviewSource = { materialId: 'stored-a', previewUrl: 'https://storage.example/play?signature=fresh', expiresAt: '2026-10-16T16:00:00Z' };
const makeApi = () => ({
  resolve: vi.fn<VideoPreviewApi['resolve']>().mockResolvedValue(null),
  download: vi.fn<VideoPreviewApi['download']>(),
  resumeDownload: vi.fn<VideoPreviewApi['resumeDownload']>().mockResolvedValue(null),
  upload: vi.fn<VideoPreviewApi['upload']>(),
  reuse: vi.fn<VideoPreviewApi['reuse']>(),
  openBrowserLogin: vi.fn<VideoPreviewApi['openBrowserLogin']>().mockResolvedValue(undefined),
  continueBrowserDownload: vi.fn<VideoPreviewApi['continueBrowserDownload']>(),
});

describe('platform video floating preview', () => {
  afterEach(() => vi.useRealTimers());
  it('reuses the confirmed original for its matched product and plays it without uploading', async () => {
    const api = makeApi(); api.reuse.mockResolvedValue(media);
    render(<VideoPreviewModal video={{ ...video, matchedProductIds: ['canonical-product'] }} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByRole('button', { name: 'pick-original-video' }));
    expect(await screen.findByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
    expect(api.reuse).toHaveBeenCalledWith(video.id, ['canonical-product'], 'resource-picked');
    expect(api.upload).not.toHaveBeenCalled(); expect(api.download).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'pick-original-video' })).not.toBeInTheDocument();
  });

  it('keeps failed original reuse retryable instead of claiming readiness', async () => {
    const api = makeApi(); api.reuse.mockRejectedValueOnce(new Error('Resource is unavailable')).mockResolvedValueOnce(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByRole('button', { name: 'pick-original-video' }));
    expect(await screen.findByTestId('picker-callback-error')).toHaveTextContent('Resource is unavailable');
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick-original-video' }));
    expect(await screen.findByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
    expect(api.reuse).toHaveBeenCalledTimes(2);
  });
  it('does not equate playable shared media with workspace ingestion', async () => {
    const api = makeApi(); api.resolve.mockResolvedValue(media);
    render(<VideoPreviewModal video={{ ...video, ingestState: 'shared_preview' }} previewApi={api} onClose={vi.fn()} />);
    await screen.findByTestId('video.preview.media');
    expect(screen.getByText('公共库可预览，待校验后使用')).toBeInTheDocument();
    expect(screen.queryByText('平台视频 · 本空间已入库')).not.toBeInTheDocument();
  });
  it('labels workspace-ready media as ingested', async () => {
    const api = makeApi(); api.resolve.mockResolvedValue(media);
    render(<VideoPreviewModal video={{ ...video, ingestState: 'workspace_ready' }} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByText('平台视频 · 本空间已入库')).toBeInTheDocument();
  });
  it('marks a completed recovered ingest as local even before the source prop refreshes', async () => {
    const api = makeApi(); api.resumeDownload.mockResolvedValue(media);
    const view = render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByText('平台视频 · 本空间已入库')).toBeInTheDocument();
    api.resolve.mockResolvedValue(media); api.resumeDownload.mockResolvedValue(null);
    view.rerender(<VideoPreviewModal video={{ ...video, id: 'another-shared-video' }} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByText('公共库可预览，待校验后使用')).toBeInTheDocument();
  });
  it('moves the preview from its title bar', async () => {
    const api = makeApi();
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    const preview = screen.getByRole('dialog');
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue({
      x: 24, y: 100, width: 360, height: 540, top: 100, right: 384, bottom: 640, left: 24,
      toJSON: () => ({}),
    });

    const header = screen.getByTestId('video.preview.drag-handle');
    fireEvent(header, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 34, clientY: 110 }));
    fireEvent(header, new MouseEvent('pointermove', { bubbles: true, clientX: 220, clientY: 160 }));
    fireEvent(header, new MouseEvent('pointerup', { bubbles: true }));

    expect(preview).toHaveStyle({ left: '210px', top: '150px', right: 'auto', bottom: 'auto' });
  });

  it('restores an in-flight preview download after the modal is reopened', async () => {
    const api = makeApi();
    let finish!: (value: VideoPreviewSource) => void;
    api.resumeDownload.mockImplementation((_sourceId, onProgress) => {
      onProgress({
        batchId: 'batch-a', jobId: 'job-a', status: 'downloading', attempts: 1, elapsedMs: 9000,
        browserAgent: { state: 'ready', detail: '专用浏览器在线', online: true, lastHeartbeatAt: new Date().toISOString() },
      });
      return new Promise((resolve) => { finish = resolve; });
    });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByText('专用浏览器正在下载原视频')).toBeInTheDocument();
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('任务编号：job-a');
    expect(api.download).not.toHaveBeenCalled();
    await act(async () => finish(media));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
  });

  it('automatically refreshes a failed playback address without requiring a click', async () => {
    vi.useFakeTimers();
    const api = makeApi();
    api.resolve.mockResolvedValueOnce(media).mockResolvedValueOnce({ ...media, previewUrl: 'https://storage.example/recovered' });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await act(async () => {});
    fireEvent.error(screen.getByTestId('video.preview.media'));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', 'https://storage.example/recovered');
    expect(api.resolve).toHaveBeenCalledTimes(2);
  });

  it('renews before expiry and retains paused playback progress', async () => {
    vi.useFakeTimers();
    const api = makeApi();
    api.resolve.mockResolvedValueOnce({ ...media, expiresAt: new Date(Date.now() + 60000).toISOString() })
      .mockResolvedValueOnce({ ...media, previewUrl: 'https://storage.example/renewed', expiresAt: new Date(Date.now() + 3600000).toISOString() });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await act(async () => {});
    const previous = screen.getByTestId('video.preview.media') as HTMLVideoElement;
    previous.currentTime = 12;
    await act(async () => vi.advanceTimersByTime(30000));
    const renewed = screen.getByTestId('video.preview.media') as HTMLVideoElement;
    vi.spyOn(renewed, 'pause').mockImplementation(() => {});
    fireEvent.loadedMetadata(renewed);
    expect(renewed).toHaveAttribute('src', 'https://storage.example/renewed');
    expect(renewed.currentTime).toBe(12);
    expect(renewed.pause).toHaveBeenCalled();
    expect(api.resolve).toHaveBeenCalledTimes(2);
  });

  it('limits consecutive automatic failures and retries when the network returns', async () => {
    vi.useFakeTimers();
    const api = makeApi(); api.resolve.mockRejectedValue(new Error('storage offline'));
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => vi.advanceTimersByTime(2000));
    await act(async () => vi.advanceTimersByTime(10000));
    expect(api.resolve).toHaveBeenCalledTimes(3);
    api.resolve.mockResolvedValue(media);
    await act(async () => fireEvent(window, new Event('online')));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
  });
  it('never embeds a Douyin webpage and keeps its original link separate', async () => {
    const api = makeApi();
    const { container } = render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByText('已采集原视频链接，尚未下载')).toBeInTheDocument();
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
    expect(screen.getByTestId('video.preview.external.footer')).toHaveAttribute('href', video.sourceUrl);
    expect(screen.getByTestId('video.preview.upload')).toBeEnabled();
  });

  it('resolves uploaded files by source ID and plays signed URLs without requiring an extension', async () => {
    const api = makeApi(); api.resolve.mockResolvedValue(media);
    render(<VideoPreviewModal video={{ ...video, previewUrl: 'https://storage.example/stale' }} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
    expect(api.resolve).toHaveBeenCalledWith(video.id, expect.any(AbortSignal));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('controls');
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('playsinline');
  });

  it('已入库可播放时不再显示下载或重复上传入口', async () => {
    const api = makeApi(); api.resolve.mockResolvedValue(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);

    await screen.findByTestId('video.preview.media');
    expect(screen.queryByTestId('video.preview.download')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video.preview.upload')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video.preview.upload.input')).not.toBeInTheDocument();
    expect(screen.getByTestId('video.preview.external.footer')).toBeInTheDocument();
    expect(screen.getByTestId('video.preview.retry')).toBeInTheDocument();
  });

  it('uploads to the matched product, shows validation and stays in the current preview', async () => {
    const api = makeApi(); const onClose = vi.fn();
    let finish!: (value: VideoPreviewSource) => void;
    let phase!: (value: VideoUploadPhase) => void;
    api.upload.mockImplementation((_id, _products, _file, callback) => { phase = callback; return new Promise((resolve) => { finish = resolve; }); });
    render(<VideoPreviewModal video={{ ...video, matchedProductIds: ['canonical-product'] }} previewApi={api} onClose={onClose} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    const file = new File(['real-video'], 'local.mp4', { type: 'video/mp4' });
    fireEvent.change(screen.getByTestId('video.preview.upload.input'), { target: { files: [file] } });
    expect(api.upload).toHaveBeenCalledWith(video.id, ['canonical-product'], file, expect.any(Function));
    expect(screen.getByRole('status')).toHaveTextContent('正在上传');
    expect(screen.getByTestId('video.preview.close')).toBeDisabled();
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
    act(() => phase('verifying'));
    expect(screen.getByRole('status')).toHaveTextContent('正在校验视频并归档');
    await act(async () => finish(media));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
    expect(screen.getByTestId('video.preview.close')).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('downloads the collected original link into storage without requiring a local file', async () => {
    const api = makeApi();
    let finish!: (value: VideoPreviewSource) => void;
    let progress!: (value: VideoPreviewDownloadProgress) => void;
    api.download.mockImplementation((_sourceId, _productIds, callback) => {
      progress = callback;
      return new Promise((resolve) => { finish = resolve; });
    });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByTestId('video.preview.download'));
    expect(api.download).toHaveBeenCalledWith(video.id, ['product-a'], expect.any(Function));
    expect(screen.getByRole('status')).toHaveTextContent('正在创建下载任务');
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'awaiting_rpa', attempts: 0, elapsedMs: 12000, browserAgent: { state: 'ready', detail: '专用浏览器在线', online: true, lastHeartbeatAt: new Date().toISOString() } }));
    expect(screen.getByRole('status')).toHaveTextContent('等待专用浏览器领取任务');
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('已等待 12 秒');
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('专用浏览器在线');
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'downloading', attempts: 1, elapsedMs: 15000, browserAgent: { state: 'ready', detail: '正在处理当前视频', online: true, lastHeartbeatAt: new Date().toISOString() } }));
    expect(screen.getByRole('status')).toHaveTextContent('专用浏览器正在下载原视频');
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'verifying', attempts: 1, elapsedMs: 20000 }));
    expect(screen.getByRole('status')).toHaveTextContent('正在校验视频并归档');
    expect(screen.getByTestId('video.preview.close')).toBeDisabled();
    await act(async () => finish(media));
    expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
  });

  it('keeps elapsed time moving while the backend download request is pending', async () => {
    vi.useFakeTimers();
    const api = makeApi();
    let progress!: (value: VideoPreviewDownloadProgress) => void;
    api.download.mockImplementation((_sourceId, _productIds, callback) => {
      progress = callback;
      return new Promise(() => {});
    });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId('video.preview.download'));
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'queued', attempts: 0, elapsedMs: 0 }));
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('已等待 0 秒');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('已等待 2 秒');
  });

  it('shows a terminal download failure and keeps the backend reason visible', async () => {
    const api = makeApi();
    let progress!: (value: VideoPreviewDownloadProgress) => void;
    let fail!: (reason: Error) => void;
    api.download.mockImplementation((_sourceId, _productIds, callback) => {
      progress = callback;
      return new Promise((_resolve, reject) => { fail = reject; });
    });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByTestId('video.preview.download'));
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'failed', attempts: 2, elapsedMs: 5000 }));
    await act(async () => fail(new Error('该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。')));
    expect(screen.getByRole('status')).toHaveTextContent('原视频下载失败');
    expect(screen.getByRole('alert')).toHaveTextContent('该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。');
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('原视频下载失败');
    expect(screen.getByTestId('video.preview.download-status')).toHaveTextContent('尝试 2 次');
    expect(screen.queryByTestId('video.preview.login-required')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('刷新播放地址')).not.toBeInTheDocument();
  });

  it('shows a login recovery action for the existing browser download batch', async () => {
    const api = makeApi();
    let progress!: (value: VideoPreviewDownloadProgress) => void;
    let fail!: (reason: Error) => void;
    api.download.mockImplementation((_sourceId, _productIds, callback) => {
      progress = callback;
      return new Promise((_resolve, reject) => { fail = reject; });
    });
    api.continueBrowserDownload.mockResolvedValue(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByTestId('video.preview.download'));
    act(() => progress({ batchId: 'batch-a', jobId: 'job-a', status: 'failed', attempts: 1, elapsedMs: 3000, browserAgent: { state: 'login_required', detail: '请登录抖音后继续', online: true, lastHeartbeatAt: new Date().toISOString() } }));
    await act(async () => fail(new Error('抖音登录已失效')));
    expect(await screen.findByTestId('video.preview.login-required')).toHaveTextContent('专用浏览器需要重新登录抖音');
    fireEvent.click(screen.getByRole('button', { name: '打开专用浏览器登录' }));
    await waitFor(() => expect(api.openBrowserLogin).toHaveBeenCalledWith('batch-a'));
    expect(await screen.findByTestId('video.preview.login-message')).toHaveTextContent('专用浏览器已打开');
    fireEvent.click(screen.getByRole('button', { name: '登录完成，继续下载' }));
    await waitFor(() => expect(api.continueBrowserDownload).toHaveBeenCalledWith(video.id, 'batch-a', expect.any(Function)));
    expect(await screen.findByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
  });

  it('shows offline login diagnostics as a previous pause reason rather than a current login requirement', async () => {
    const api = makeApi();
    api.download.mockImplementation(async (_id, _products, onProgress) => {
      onProgress({ batchId: 'batch-a', jobId: 'job-a', status: 'failed', attempts: 1, elapsedMs: 3000,
        browserAgent: { state: 'login_required', detail: '请先登录', online: false, lastHeartbeatAt: '2026-11-09T13:00:41Z' } });
      throw new Error('上次下载已中断');
    });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    fireEvent.click(screen.getByTestId('video.preview.download'));
    expect(await screen.findByTestId('video.preview.download-status')).toHaveTextContent('未连接 · 上次暂停原因：请先登录');
    expect(screen.queryByTestId('video.preview.login-required')).not.toBeInTheDocument();
    expect(api.openBrowserLogin).not.toHaveBeenCalled();
  });

  it('surfaces upload errors and lets the same local file be retried', async () => {
    const api = makeApi(); api.upload.mockRejectedValueOnce(new Error('视频文件损坏')).mockResolvedValueOnce(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    const input = screen.getByTestId('video.preview.upload.input');
    const file = new File(['bad'], 'local.mp4');
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('视频文件损坏');
    expect(input).toHaveValue('');
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByTestId('video.preview.media')).toHaveAttribute('src', media.previewUrl);
    expect(api.upload).toHaveBeenCalledTimes(2);
  });

  it('refreshes expired URLs after a playback error and releases the player on minimize', async () => {
    const api = makeApi(); api.resolve.mockResolvedValueOnce(media).mockResolvedValueOnce({ ...media, previewUrl: 'https://storage.example/refreshed' });
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    fireEvent.error(await screen.findByTestId('video.preview.media'));
    expect(screen.getByRole('alert')).toHaveTextContent('播放地址已过期');
    fireEvent.click(screen.getByTestId('video.preview.retry'));
    await waitFor(() => expect(screen.getByTestId('video.preview.media')).toHaveAttribute('src', 'https://storage.example/refreshed'));
    fireEvent.click(screen.getByTestId('video.preview.minimize'));
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('video.preview.minimize'));
    expect(screen.getByTestId('video.preview.media')).toBeInTheDocument();
  });

  it('ignores stale responses when switching to another material', async () => {
    const api = makeApi(); let finish!: (value: VideoPreviewSource) => void;
    api.resolve.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(null);
    const { rerender } = render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    rerender(<VideoPreviewModal video={{ ...video, id: 'source-b' }} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('已采集原视频链接，尚未下载');
    await act(async () => finish(media));
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
    expect(api.resolve.mock.calls[0][1]?.aborted).toBe(true);
  });

  it('does not present API failures as missing files', async () => {
    const api = makeApi(); api.resolve.mockRejectedValueOnce(new Error('素材存储尚未配置')).mockResolvedValueOnce(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('素材存储尚未配置');
    fireEvent.click(screen.getByTestId('video.preview.retry'));
    expect(await screen.findByTestId('video.preview.media')).toBeInTheDocument();
  });

  it('does not describe an uploaded but unreadable asset as never uploaded', async () => {
    const api = makeApi();
    render(<VideoPreviewModal video={{ ...video, assetId: 'asset-a' }} previewApi={api} onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('素材有上传记录');
    expect(screen.queryByText('已采集原视频链接，尚未下载')).not.toBeInTheDocument();
  });
});
