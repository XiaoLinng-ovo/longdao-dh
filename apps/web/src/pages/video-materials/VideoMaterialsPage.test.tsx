import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { VideoMaterialsPage } from './VideoMaterialsPage';
import { ServerApiError } from '../../services/server-api';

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

  it('用卡片点击切换素材筛选，而不是依赖原生下拉', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '卡片筛选素材', creatorName: '测试达人', platform: '抖音', views: 100000, conversionRate: 6.2, durationSeconds: 25 },
    ]);

    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('video.platform.card.小红书'));
    fireEvent.click(screen.getByTestId('video.sort.card.conversion'));
    fireEvent.click(screen.getByTestId('video.period.card.近15天'));
    fireEvent.click(screen.getByTestId('video.creator.card.头部达人'));
    fireEvent.click(screen.getByTestId('video.duration.card.15-30秒'));

    expect(screen.getByTestId('video.platform.card.小红书')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('video.sort.card.conversion')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('video.period.card.近15天')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('video.creator.card.头部达人')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('video.duration.card.15-30秒')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: '小红书', sort: 'conversion', period: '近15天', creatorLevel: '头部达人', duration: '15-30秒',
    })));
    expect(screen.getAllByRole('combobox').every((element) => element.classList.contains('video-filter-compat'))).toBe(true);
  });
  it('keeps displayed materials constrained to the selected products', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '选中商品素材', creatorName: '达人一', platform: '抖音', views: 100000, conversionRate: 5.5, durationSeconds: 30 },
      { id: 'v2', productId: 'p2', title: '未选商品素材', creatorName: '达人二', platform: '抖音', views: 90000, conversionRate: 4.8, durationSeconds: 28 },
    ]);

    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());
    expect(screen.queryByTestId('video.card.v2')).not.toBeInTheDocument();
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: ['p1'] }));
  });
  it('renders recoverable loading, error and empty states', async () => {
    const listVideos = vi.fn().mockRejectedValue(new Error('down'));
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
  });

  it('shows the product mapping error instead of silently treating it as an empty result', async () => {
    const listVideos = vi.fn().mockRejectedValue(new ServerApiError('当前选品商品尚未关联平台商品，无法查询短视频素材。', 'PRODUCT_SELECTION_MAPPING_REQUIRED', 409));
    render(<VideoMaterialsPage selectedProductIds={['mock-product-1-1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('当前选品商品尚未关联平台商品'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('暂无匹配的视频素材');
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
