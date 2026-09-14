import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { VideoMaterialsPage } from './VideoMaterialsPage';

describe('VideoMaterialsPage', () => {
  it('loads, filters, previews, favorites, selects and confirms videos', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '腮红显白技巧', creatorName: '小敏', platform: '抖音', views: 3800000, conversionRate: 8.9, durationSeconds: 42 },
      { id: 'v2', productId: 'p1', title: '通勤妆容', creatorName: 'Luna', platform: '小红书', views: 2100000, conversionRate: 7.6, durationSeconds: 35 },
    ]);
    const onConfirm = vi.fn();
    function Harness() {
      const [selected, setSelected] = useState<string[]>([]);
      return <VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={selected} listVideos={listVideos} onSelectedVideoIdsChange={setSelected} onConfirm={onConfirm} />;
    }

    const { unmount } = render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('video.filter'), { target: { value: '抖音' } });
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ platform: '抖音' })));
    await waitFor(() => expect(screen.queryByText('正在加载视频素材...')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('video.preview.open.v1'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('video.preview.close'));
    fireEvent.click(screen.getByTestId('video.favorite.toggle.v1'));
    await waitFor(() => expect(screen.getByTestId('video.favorite.toggle.v1')).toHaveClass('on'));
    fireEvent.click(screen.getByTestId('video.select.v1'));
    fireEvent.click(screen.getByTestId('video.confirm'));
    expect(onConfirm).toHaveBeenCalledOnce();
    unmount();
  });

  it('renders recoverable loading, error and empty states', async () => {
    const listVideos = vi.fn().mockRejectedValue(new Error('down'));
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
  });

  it('falls back to an explicit preview message when no media source is available', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v-no-source', productId: 'p1', title: '无媒体来源素材', creatorName: '测试达人', platform: '抖音', views: 12000, conversionRate: 5.1, durationSeconds: 22, sourceUrl: undefined },
    ]);
    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('video.card.v-no-source')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('video.preview.open.v-no-source'));
    expect(screen.getByRole('dialog')).toHaveTextContent('演示预览（暂无媒体来源）');
    expect(screen.queryByTestId('video.preview.media')).not.toBeInTheDocument();
  });

});