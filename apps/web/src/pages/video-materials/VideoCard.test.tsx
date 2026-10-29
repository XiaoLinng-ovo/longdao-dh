import { render, screen } from '@testing-library/react';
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
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('仅有原视频链接，未下载');
  });

  it('marks a material with an attached asset as playable', () => {
    render(<VideoCard video={{ ...source, assetId: 'asset-a', previewUrl: 'https://storage.example/video.mp4', downloadStatus: 'downloaded' }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('已入库，可播放');
    expect(screen.getByTestId('video.preview.open.source-a')).toHaveAttribute('aria-label', '播放原视频');
  });

  it('prioritizes a verified preview over a stale link-only collection flag', () => {
    render(<VideoCard video={{ ...source, assetId: 'asset-a', previewUrl: 'https://storage.example/video.mp4', downloadStatus: 'link_only' }} selected={false} favorite={false} onPreview={vi.fn()} onFavorite={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId('video.ingest.source-a')).toHaveTextContent('已入库，可播放');
    expect(screen.getByTestId('video.preview.open.source-a')).toHaveAttribute('aria-label', '播放原视频');
  });
});
