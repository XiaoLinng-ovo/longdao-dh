import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { VideoMaterial } from '../../features/workspace/types';
import { VideoCard } from './VideoCard';

const source: VideoMaterial = { id: 'source-a', productId: 'product-a', title: '原视频', creatorName: '达人', platform: '抖音', views: 2000, conversionRate: 5, durationSeconds: 20, sourceUrl: 'https://www.douyin.com/video/123' };

describe('video source links', () => {
  it('keeps the original webpage link after a platform file is attached', () => {
    render(<VideoCard video={{ ...source, sourceUrl: 'https://storage.example/signed', originalSourceUrl: source.sourceUrl }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.source.source-a')).toHaveAttribute('href', source.sourceUrl);
  });

  it('retains the source link for collected videos without an uploaded file', () => {
    render(<VideoCard video={source} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.source.source-a')).toHaveAttribute('href', source.sourceUrl);
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('原视频未保存，需要下载');
    expect(screen.queryByTestId('video.cover-action.source-a')).not.toBeInTheDocument();
  });

  it('shows an available cover without an upload badge when the original video is not downloaded', () => {
    const { container } = render(<VideoCard video={{ ...source, coverUrl: 'https://storage.example/cover.jpg' }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://storage.example/cover.jpg');
    expect(screen.queryByTestId('video.cover-action.source-a')).not.toBeInTheDocument();
    expect(screen.getByText('00:20')).toBeInTheDocument();
  });

  it('marks a material with an attached asset as playable', () => {
    render(<VideoCard video={{ ...source, assetId: 'asset-a', previewUrl: 'https://storage.example/video.mp4', downloadStatus: 'downloaded' }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('已入库，可播放');
    expect(screen.getByTestId('video.preview.open.source-a')).toHaveAttribute('aria-label', '播放原视频');
    expect(screen.getByTestId('video.cover-action.source-a')).toBeInTheDocument();
  });

  it('prioritizes a verified preview over a stale link-only collection flag', () => {
    render(<VideoCard video={{ ...source, assetId: 'asset-a', previewUrl: 'https://storage.example/video.mp4', downloadStatus: 'link_only' }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('已入库，可播放');
    expect(screen.getByTestId('video.preview.open.source-a')).toHaveAttribute('aria-label', '播放原视频');
  });

  it('retries an expired cover when the same card receives its uploaded video', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'COVER_SOURCE_EXPIRED' } }), { status: 409, headers: { 'content-type': 'application/json' } }));
    try {
      const video = { ...source, coverUrl: '/api/v1/video-materials/source-a/cover' };
      const callbacks = { onPreview: vi.fn(), onFavorite: vi.fn(), onSelect: vi.fn() };
      const { container, rerender } = render(<VideoCard video={video} selected={false} favorite={false} {...callbacks} />);
      fireEvent.error(container.querySelector('img')!);
      await act(async () => { await Promise.resolve(); });
      expect(container.querySelector('img')).toBeNull();
      rerender(<VideoCard video={{ ...video, assetId: 'new-asset', previewUrl: '/api/v1/video-materials/source-a/media', downloadStatus: 'downloaded' }} selected={false} favorite={false} {...callbacks} />);
      expect(container.querySelector('img')).toHaveAttribute('src', video.coverUrl);
      expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('已入库，可播放');
    } finally {
      fetcher.mockRestore();
    }
  });
});
