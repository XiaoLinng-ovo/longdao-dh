import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoPreviewModal } from './VideoPreviewModal';
import type { VideoMaterial } from '../../features/workspace/types';
import type { VideoPreviewApi, VideoPreviewSource, VideoUploadPhase } from '../../services/video-preview-api';

const video: VideoMaterial = { id: 'source-a', productId: 'product-a', title: '采集原视频', creatorName: '达人', platform: '抖音', views: 2000, conversionRate: 5, durationSeconds: 20, sourceUrl: 'https://www.douyin.com/video/123' };
const media: VideoPreviewSource = { materialId: 'stored-a', previewUrl: 'https://storage.example/play?signature=fresh', expiresAt: '2026-10-16T16:00:00Z' };
const makeApi = () => ({ resolve: vi.fn<VideoPreviewApi['resolve']>().mockResolvedValue(null), upload: vi.fn<VideoPreviewApi['upload']>() });

describe('platform video floating preview', () => {
  afterEach(() => vi.useRealTimers());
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
    expect(await screen.findByText('该素材尚未上传视频文件')).toBeInTheDocument();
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

  it('uploads to the matched product, shows validation and stays in the current preview', async () => {
    const api = makeApi(); const onClose = vi.fn();
    let finish!: (value: VideoPreviewSource) => void;
    let phase!: (value: VideoUploadPhase) => void;
    api.upload.mockImplementation((_id, _products, _file, callback) => { phase = callback; return new Promise((resolve) => { finish = resolve; }); });
    render(<VideoPreviewModal video={{ ...video, matchedProductIds: ['canonical-product'] }} previewApi={api} onClose={onClose} />);
    await screen.findByText('该素材尚未上传视频文件');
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

  it('surfaces upload errors and lets the same local file be retried', async () => {
    const api = makeApi(); api.upload.mockRejectedValueOnce(new Error('视频文件损坏')).mockResolvedValueOnce(media);
    render(<VideoPreviewModal video={video} previewApi={api} onClose={vi.fn()} />);
    await screen.findByText('该素材尚未上传视频文件');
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
    await screen.findByText('该素材尚未上传视频文件');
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
    expect(screen.queryByText('该素材尚未上传视频文件')).not.toBeInTheDocument();
  });
});
