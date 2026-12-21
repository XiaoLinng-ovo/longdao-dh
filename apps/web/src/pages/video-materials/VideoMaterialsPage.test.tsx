import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoMaterialsPage } from './VideoMaterialsPage';
import { ServerApiError } from '../../services/server-api';
import type { VideoFilters, VideoListOptions, VideoMaterial } from '../../features/workspace/types';

describe('VideoMaterialsPage', () => {
  afterEach(() => vi.useRealTimers());
  const sample = (id: string): VideoMaterial => ({ id, productId: 'p1', assetId: 'asset-' + id, title: id, creatorName: 'test', platform: '抖音', views: 100, conversionRate: 1, durationSeconds: 15, sourceUrl: 'https://douyin.com/video/' + id });
  it('omits the material page title copy while preserving status and scope controls', async () => {
    render(<VideoMaterialsPage headerActions={<button>查看下载任务</button>} selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={vi.fn().mockResolvedValue([sample('title-check')])} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await screen.findByTestId('video.card.title-check');
    expect(screen.queryByText('短视频素材', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '匹配商品相关素材' })).not.toBeInTheDocument();
    expect(screen.queryByText('素材筛选', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '按条件查找合适的视频素材' })).not.toBeInTheDocument();
    expect(screen.getByText('已加载 1 条素材')).toBeInTheDocument();
    expect(screen.getByTestId('video.scope.library')).toBeInTheDocument();
    expect(screen.getByTestId('video.scope.selected')).toBeInTheDocument();
    const toolbar = screen.getByTestId('video.scope.library').closest('.video-materials-toolbar');
    expect(toolbar).toContainElement(screen.getByText('已加载 1 条素材'));
    expect(toolbar).toContainElement(screen.getByRole('button', { name: '查看下载任务' }));
  });
  it.each([false, true])('unlinked ready materials require recreation mode=%s', async (recreationMode) => {
    const reference = { ...sample('reference'), productId: '', ingestState: 'workspace_ready' as const };
    const confirm = vi.fn();
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={['reference']} listVideos={vi.fn().mockResolvedValue([reference])} onSelectedVideoIdsChange={vi.fn()} onConfirm={confirm} recreationMode={recreationMode} />);
    await screen.findByTestId('video.card.reference');
    await waitFor(() => expect(screen.getByTestId('video.confirm').hasAttribute('disabled')).toBe(!recreationMode));
    fireEvent.click(screen.getByTestId('video.confirm'));
    expect(confirm).toHaveBeenCalledTimes(recreationMode ? 1 : 0);
    if (!recreationMode) expect(screen.getByRole('alert')).toHaveTextContent('未关联商品');
  });
  it('displays partial pages immediately, cancels stale filters and ignores stale results', async () => {
    let pending: VideoFilters & VideoListOptions;
    let complete: (items: VideoMaterial[]) => void = () => undefined;
    const listVideos = vi.fn((filters: VideoFilters & VideoListOptions) => {
      if (filters.platform === '小红书') return Promise.resolve([sample('fresh')]);
      pending = filters;
      return new Promise<VideoMaterial[]>(resolve => { complete = resolve; });
    });
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    act(() => pending.onProgress?.([sample('partial')]));
    expect(screen.getByTestId('video.card.partial')).toBeInTheDocument();
    expect(screen.getByText('已加载 1 条，继续加载中')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('video.filter'), { target: { value: '小红书' } });
    await screen.findByTestId('video.card.fresh');
    expect(pending!.signal?.aborted).toBe(true);
    await act(async () => { pending.onProgress?.([sample('stale')]); complete([sample('stale')]); });
    expect(screen.queryByTestId('video.card.stale')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video.card.partial')).not.toBeInTheDocument();
  });
  it('bounds rendered cards to 48 per page and preserves selection across pages', async () => {
    const items = Array.from({ length: 105 }, (_, index) => sample('page-' + index));
    const listVideos = vi.fn().mockResolvedValue(items);
    function Harness() {
      const [ids, setIds] = useState<string[]>([]);
      return <VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={ids} listVideos={listVideos} onSelectedVideoIdsChange={setIds} onConfirm={vi.fn()} />;
    }
    const { container } = render(<Harness />);
    await screen.findByTestId('video.card.page-0');
    expect(container.querySelectorAll('.video-card')).toHaveLength(48);
    fireEvent.click(screen.getByTestId('video.select.page-0'));
    fireEvent.click(screen.getByRole('button', { name: '下一页素材' }));
    expect(screen.getByTestId('video.card.page-48')).toBeInTheDocument();
    expect(screen.queryByTestId('video.card.page-0')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一页素材' }));
    expect(container.querySelectorAll('.video-card')).toHaveLength(9);
    expect(screen.getByRole('button', { name: '下一页素材' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '上一页素材' }));
    fireEvent.click(screen.getByRole('button', { name: '上一页素材' }));
    expect(screen.getByTestId('video.card.page-0')).toHaveClass('checked');
    expect(listVideos).toHaveBeenCalledTimes(1);
  });
  it('lets the user retry an interrupted list without treating it as complete', async () => {
    const listVideos = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([sample('recovered')]);
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await screen.findByRole('alert');
    expect(screen.getByText('加载未完成，已获取 0 条')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await screen.findByTestId('video.card.recovered');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('loads, filters, previews, favorites, selects and confirms videos', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', assetId: 'asset-v1', title: '腮红显白技巧', creatorName: '小敏', platform: '抖音', views: 3800000, conversionRate: 8.9, durationSeconds: 42, sourceUrl: 'https://www.douyin.com/video/42' },
      { id: 'v2', productId: 'p1', assetId: 'asset-v2', title: '通勤妆容', creatorName: 'Luna', platform: '小红书', views: 2100000, conversionRate: 7.6, durationSeconds: 35, sourceUrl: 'https://www.douyin.com/video/35' },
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

  it('默认按近30天规则筛选，可切换近7天或查看全部导入素材', async () => {
    const listVideos = vi.fn().mockResolvedValue([]);
    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    const periodSelect = screen.getByTestId('video.period.select');
    expect(Array.from((periodSelect as HTMLSelectElement).options, (option) => option.value)).toEqual(['近7天', '近30天', '全部周期']);
    expect(periodSelect).toHaveValue('近30天');
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ period: '近30天' })));
    expect(periodSelect).toHaveValue('近30天');
    fireEvent.change(periodSelect, { target: { value: '近7天' } });
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ period: '近7天' })));
    fireEvent.change(periodSelect, { target: { value: '全部周期' } });
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ period: '全部周期' })));
  });

  it('从选品进入时默认查看该商品全部周期，避免隐藏较早的已下载视频', async () => {
    const listVideos = vi.fn().mockResolvedValue([]);
    render(<VideoMaterialsPage initialView="selected" selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByTestId('video.period.select')).toHaveValue('全部周期');
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: ['p1'], period: '全部周期' })));
  });

  it('通过统一模块内的下拉框切换素材筛选条件', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '下拉筛选素材', creatorName: '测试达人', platform: '抖音', views: 100000, conversionRate: 6.2, durationSeconds: 25, sourceUrl: 'https://www.douyin.com/video/25' },
    ]);

    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('video.filter'), { target: { value: '小红书' } });
    fireEvent.change(screen.getByTestId('video.sort.select'), { target: { value: 'conversion' } });
    fireEvent.change(screen.getByTestId('video.period.select'), { target: { value: '近30天' } });
    fireEvent.change(screen.getByTestId('video.creator.select'), { target: { value: '头部达人' } });
    fireEvent.change(screen.getByTestId('video.duration.select'), { target: { value: '15-30秒' } });

    expect(screen.getByTestId('video.filter')).toHaveValue('小红书');
    expect(screen.getByTestId('video.sort.select')).toHaveValue('conversion');
    expect(screen.getByTestId('video.period.select')).toHaveValue('近30天');
    expect(screen.getByTestId('video.creator.select')).toHaveValue('头部达人');
    expect(screen.getByTestId('video.duration.select')).toHaveValue('15-30秒');
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: '小红书', sort: 'conversion', period: '近30天', creatorLevel: '头部达人', duration: '15-30秒',
    })));
    expect(screen.getAllByRole('combobox')).toHaveLength(8);
    const filterRow = screen.getByTestId('video.filter').closest('.video-filter-single-row');
    expect(screen.queryByRole('textbox', { name: '搜索视频' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('搜索标题或达人')).not.toBeInTheDocument();
    expect(filterRow).toContainElement(screen.getByTestId('video.favorite.select'));
    expect(filterRow).toContainElement(screen.getByTestId('video.safe.select'));
    expect(filterRow).toContainElement(screen.getByTestId('video.score.select'));
    expect(screen.getAllByRole('combobox').every((element) => !element.classList.contains('video-filter-compat'))).toBe(true);
    fireEvent.change(screen.getByTestId('video.favorite.select'), { target: { value: 'true' } });
    fireEvent.change(screen.getByTestId('video.safe.select'), { target: { value: 'true' } });
    fireEvent.change(screen.getByTestId('video.score.select'), { target: { value: 'true' } });
    expect(screen.getByTestId('video.favorite.select')).toHaveValue('true');
    expect(screen.getByTestId('video.safe.select')).toHaveValue('true');
    expect(screen.getByTestId('video.score.select')).toHaveValue('true');
    await waitFor(() => expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ favoriteOnly: true, safeOnly: true, highScoreOnly: true })));
  });
  it('keeps displayed materials constrained to the selected products', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '选中商品素材', creatorName: '达人一', platform: '抖音', views: 100000, conversionRate: 5.5, durationSeconds: 30, sourceUrl: 'https://www.douyin.com/video/30' },
      { id: 'v2', productId: 'p2', title: '未选商品素材', creatorName: '达人二', platform: '抖音', views: 90000, conversionRate: 4.8, durationSeconds: 28, sourceUrl: 'https://www.douyin.com/video/28' },
    ]);

    render(<VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('video.scope.selected'));

    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());
    expect(screen.queryByTestId('video.card.v2')).not.toBeInTheDocument();
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: ['p1'] }));
  });
  it('没有匹配素材时保持为空，不把其他商品素材当作推荐', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'library-v1', productId: 'seed-product', title: '枕头素材', creatorName: '推荐达人', platform: '抖音', views: 180000, conversionRate: 6.1, durationSeconds: 32, sourceUrl: 'https://www.douyin.com/video/32' },
    ]);

    render(<VideoMaterialsPage selectedProductIds={['materialized-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('video.scope.selected'));

    await waitFor(() => expect(screen.getByText('当前选中的商品暂无匹配的视频素材')).toBeInTheDocument());
    expect(screen.queryByTestId('video.card.library-v1')).not.toBeInTheDocument();
    expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['materialized-product'] }));
  });

  it('在卡片上提供可直接打开的原视频外链', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'source-v1', productId: 'source-product', title: '百应采集链接', creatorName: '采集达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0, sourceUrl: 'https://www.douyin.com/video/12345', downloadStatus: 'link_only' },
    ]);
    render(<VideoMaterialsPage selectedProductIds={['source-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    const link = await screen.findByTestId('video.source.source-v1');
    expect(link).toHaveAttribute('href', 'https://www.douyin.com/video/12345');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByTestId('video.card.source-v1')).toBeInTheDocument();
  });

  it('不保存原链接时仍按采集视频 ID 展示百应素材', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'source-id-only', productId: 'source-product', title: '百应采集视频', creatorName: '采集达人', platform: '抖音', views: 10, conversionRate: 1, durationSeconds: 5, sourceVideoId: '7690847101840456063', downloadStatus: 'link_only' },
    ]);
    render(<VideoMaterialsPage selectedProductIds={['source-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    const link = await screen.findByTestId('video.source.source-id-only');
    expect(link).toHaveAttribute('href', 'https://www.douyin.com/video/7690847101840456063');
    expect(screen.getByTestId('video.card.source-id-only')).toBeInTheDocument();
  });

  it('插件下载入库后仍展示没有原链接的同一张素材卡片', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'source-id-only', productId: 'source-product', title: '百应采集视频', creatorName: '采集达人', platform: '抖音', views: 10, conversionRate: 1, durationSeconds: 5, sourceVideoId: '7690847101840456063', downloadStatus: 'downloaded', assetId: 'archive-asset', previewUrl: '/api/preview.mp4' },
    ]);
    render(<VideoMaterialsPage selectedProductIds={['source-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(await screen.findByTestId('video.preview.open.source-id-only')).toHaveAccessibleName('播放百应采集视频');
    expect(screen.getByTestId('video.ingest.source-id-only')).toHaveTextContent('已入库，可播放');
  });

  it('下载期间静默轮询，并在原素材入库后自动切换为可播放状态', async () => {
    vi.useFakeTimers();
    const pending = { id: 'source-v1', productId: 'source-product', title: '百应采集链接', creatorName: '采集达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0, sourceUrl: 'https://www.douyin.com/video/12345', downloadStatus: 'link_only' };
    const archived = { ...pending, assetId: 'asset-source-v1', previewUrl: 'https://storage.example/source-v1.mp4', downloadStatus: 'downloaded' };
    const listVideos = vi.fn().mockResolvedValueOnce([pending]).mockResolvedValue([archived]);
    render(<VideoMaterialsPage selectedProductIds={['source-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    await act(async () => {});
    expect(screen.getByTestId('video.ingest.source-v1')).toHaveTextContent('原视频未保存，需要下载');
    expect(screen.queryByText('正在加载视频素材...')).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

    expect(screen.getByTestId('video.ingest.source-v1')).toHaveTextContent('已入库，可播放');
    expect(listVideos).toHaveBeenCalledTimes(2);
  });

  it('renders recoverable loading, error and empty states', async () => {
    const listVideos = vi.fn().mockRejectedValue(new Error('down'));
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
  });

  it('shows available materials when no product has been selected yet', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v1', productId: 'p1', title: '待选商品素材', creatorName: '测试达人', platform: '抖音', views: 100000, conversionRate: 5.5, durationSeconds: 30, sourceUrl: 'https://www.douyin.com/video/1' },
    ]);

    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('video.card.v1')).toBeInTheDocument());
    expect(screen.queryByText('暂无匹配的视频素材')).not.toBeInTheDocument();
  });
  it('shows the product mapping error instead of silently treating it as an empty result', async () => {
    const listVideos = vi.fn().mockRejectedValue(new ServerApiError('当前选品商品尚未关联平台商品，无法查询短视频素材。', 'PRODUCT_SELECTION_MAPPING_REQUIRED', 409));
    render(<VideoMaterialsPage selectedProductIds={['mock-product-1-1']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('video.scope.selected'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('当前选品商品尚未关联平台商品'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('暂无匹配的视频素材');
  });

  it('删除没有原视频链接的素材', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { id: 'v-no-source', productId: 'p1', title: '无媒体来源素材', creatorName: '测试达人', platform: '抖音', views: 12000, conversionRate: 5.1, durationSeconds: 22, sourceUrl: undefined },
    ]);
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('素材库暂无符合条件且有原视频链接的素材')).toBeInTheDocument());
    expect(screen.queryByTestId('video.card.v-no-source')).not.toBeInTheDocument();
  });

  it('does not allow a link-only reference video to enter recreation fission', async () => {
    const listVideos = vi.fn().mockResolvedValue([
      { ...sample('link-only'), assetId: undefined },
    ]);
    function Harness() {
      const [selected, setSelected] = useState<string[]>([]);
      return <VideoMaterialsPage recreationMode selectedProductIds={[]} selectedVideoIds={selected} listVideos={listVideos} onSelectedVideoIdsChange={setSelected} onConfirm={vi.fn()} />;
    }

    render(<Harness />);
    await screen.findByTestId('video.card.link-only');
    fireEvent.click(screen.getByTestId('video.select.link-only'));

    expect(screen.getByRole('alert')).toHaveTextContent('请先下载或上传 MP4 原视频后再确认');
    expect(screen.getByTestId('video.confirm')).toBeDisabled();
  });

  it('allows a selected link-only source video to start download in the product fission flow', async () => {
    const onConfirm = vi.fn();
    const listVideos = vi.fn().mockResolvedValue([
      { ...sample('link-only'), assetId: undefined, downloadStatus: 'link_only' as const },
    ]);
    function Harness() {
      const [selected, setSelected] = useState<string[]>([]);
      return <VideoMaterialsPage selectedProductIds={['p1']} selectedVideoIds={selected} listVideos={listVideos} onSelectedVideoIdsChange={setSelected} onConfirm={onConfirm} confirmLabel="下载原视频并进入裂变 ↗" />;
    }

    render(<Harness />);
    await screen.findByTestId('video.card.link-only');
    fireEvent.click(screen.getByTestId('video.select.link-only'));

    const confirm = screen.getByTestId('video.confirm');
    expect(confirm).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

});


describe('VideoMaterialsPage association diagnostics', () => {
  it('keeps remapped source video candidates visible and explains missing products', async () => {
    const listVideos = vi.fn().mockResolvedValue([{ id: 'source-v', productId: 'buyin-product-123', matchedProductIds: ['doubao-baiying:earphone'], matchBasis: 'exact_title_category', title: '耳机带货原视频', productName: '耳机', creatorName: '达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0, sourceUrl: 'https://www.douyin.com/video/123', downloadStatus: 'link_only' }]);
    render(<VideoMaterialsPage selectedProductIds={['doubao-baiying:earphone', 'doubao-baiying:missing']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('video.scope.selected'));
    await waitFor(() => expect(screen.getByTestId('video.card.source-v')).toBeInTheDocument());
    expect(screen.getByTestId('video.match.summary')).toHaveTextContent('已选 2 个商品，1 个找到关联或候选素材，1 个暂无可用关联');
    expect(screen.getByTestId('video.match.candidate.source-v')).toHaveTextContent('商品 ID 待核验');
    expect(screen.getByTestId('video.match.summary')).toHaveTextContent('未匹配商品：1 个');
    expect(screen.getByTestId('video.match.summary')).not.toHaveTextContent('需要补采原始商品 ID');
  });
  it('reports zero matches without claiming that the material library has been updated', async () => {
    render(<VideoMaterialsPage selectedProductIds={['missing']} selectedVideoIds={[]} listVideos={vi.fn().mockResolvedValue([])} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('video.scope.selected'));
    await waitFor(() => expect(screen.getByTestId('video.match.summary')).toHaveTextContent('1 个暂无可用关联'));
    expect(screen.getByText('已加载 0 条关联素材')).toBeInTheDocument();
    expect(screen.queryByText('素材库已更新')).not.toBeInTheDocument();
  });
});


describe('VideoMaterialsPage library recovery', () => {
  const material = { id: 'imported', productId: 'source-product', title: '采集原视频', creatorName: '达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0, sourceUrl: 'https://www.douyin.com/video/123', downloadStatus: 'link_only' as const };

  it('从选品进入时首次请求即限定商品，隐藏其他商品素材', async () => {
    const listVideos = vi.fn().mockResolvedValue([material, { ...material, id: 'unrelated', productId: 'other-product' }]);
    render(<VideoMaterialsPage initialView="selected" selectedProductIds={['source-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await screen.findByTestId('video.card.imported');
    expect(listVideos).toHaveBeenCalledTimes(1);
    expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['source-product'] }));
    expect(screen.getByTestId('video.scope.selected')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('video.card.unrelated')).not.toBeInTheDocument();
  });

  it('切换查看范围清除之前勾选，避免将全库视频带入商品匹配', async () => {
    const change = vi.fn();
    render(<VideoMaterialsPage selectedProductIds={['source-product']} selectedVideoIds={['unrelated']} listVideos={vi.fn().mockResolvedValue([material])} onSelectedVideoIdsChange={change} onConfirm={vi.fn()} />);
    await screen.findByTestId('video.card.imported');
    fireEvent.click(screen.getByTestId('video.scope.selected'));
    expect(change).toHaveBeenLastCalledWith([]);
    await screen.findByTestId('video.match.summary');
    fireEvent.click(screen.getByTestId('video.scope.library'));
    expect(change).toHaveBeenCalledTimes(2);
    await screen.findByText('已加载 1 条素材');
  });

  it('商品关联失效时在列表报错，阻止旧勾选继续创建下载任务', async () => {
    const onConfirm = vi.fn();
    render(<VideoMaterialsPage initialView="selected" selectedProductIds={['missing']} selectedVideoIds={['old-video']} listVideos={vi.fn().mockRejectedValue(new ServerApiError('历史商品不存在', 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', 404))} onSelectedVideoIdsChange={vi.fn()} onConfirm={onConfirm} />);
    expect(screen.getByTestId('video.confirm')).toBeDisabled();
    await screen.findByRole('alert');
    expect(screen.getByTestId('video.confirm')).toBeDisabled();
    fireEvent.click(screen.getByTestId('video.confirm'));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('关联加载失败仍允许查看已有下载任务', async () => {
    const onConfirm = vi.fn();
    render(<VideoMaterialsPage initialView="selected" confirmWithoutSelection selectedProductIds={['missing']} selectedVideoIds={[]} listVideos={vi.fn().mockRejectedValue(new Error('failed'))} onSelectedVideoIdsChange={vi.fn()} onConfirm={onConfirm} />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByTestId('video.confirm'));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('历史已选商品失效也默认加载全部素材，不伪称关联结果', async () => {
    const listVideos = vi.fn().mockImplementation(async (filters) => {
      if (filters.productIds.length) throw new ServerApiError('历史商品不存在', 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', 404);
      return [material, { ...material, id: 'no-source', sourceUrl: undefined }];
    });
    const onSelectedVideoIdsChange = vi.fn();
    render(<VideoMaterialsPage selectedProductIds={['old-product']} selectedVideoIds={['previous-video']} listVideos={listVideos} onSelectedVideoIdsChange={onSelectedVideoIdsChange} onConfirm={vi.fn()} />);
    await screen.findByTestId('video.card.imported');
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: [] }));
    expect(screen.getByTestId('video.scope.library')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('已加载 1 条素材')).toBeInTheDocument();
    expect(screen.queryByTestId('video.match.summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video.card.no-source')).not.toBeInTheDocument();
    expect(onSelectedVideoIdsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('video.preview.open.imported'));
    expect(screen.queryByTestId('video.preview.iframe')).not.toBeInTheDocument();
    expect(screen.getByTestId('video.preview.empty')).toHaveTextContent('已采集原视频链接，尚未下载');
    expect(screen.getByTestId('video.preview.external.footer')).toHaveAttribute('href', material.sourceUrl);
  });

  it('选中商品失效时通知上层清除失效选择，同时保留明确错误', async () => {
    const onStaleSelection = vi.fn();
    const listVideos = vi.fn().mockImplementation(async (filters) => {
      if (filters.productIds.length) throw new ServerApiError('历史商品不存在', 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', 404);
      return [material];
    });
    render(<VideoMaterialsPage initialView="selected" selectedProductIds={['old-product']} selectedVideoIds={['old-video']} listVideos={listVideos} onStaleSelection={onStaleSelection} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(onStaleSelection).toHaveBeenCalledOnce());
    expect(await screen.findByRole('alert')).toHaveTextContent('历史商品不存在');
  });

  it('匹配校验报错后可主动返回全库，保留严格匹配校验', async () => {
    const listVideos = vi.fn().mockImplementation(async (filters) => {
      if (filters.productIds.length) throw new ServerApiError('历史商品不存在', 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', 404);
      return [material];
    });
    render(<VideoMaterialsPage selectedProductIds={['old-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await screen.findByTestId('video.card.imported');
    fireEvent.click(screen.getByTestId('video.scope.selected'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('历史商品不存在'));
    expect(screen.queryByTestId('video.card.imported')).not.toBeInTheDocument();
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: ['old-product'] }));
    fireEvent.click(screen.getByRole('button', { name: '查看全部素材库' }));
    await screen.findByTestId('video.card.imported');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(listVideos).toHaveBeenLastCalledWith(expect.objectContaining({ productIds: [] }));
  });

  it('审核素材仍限定当前商品，且隐藏投流入口', async () => {
    const listVideos = vi.fn().mockResolvedValue([material]);
    render(<VideoMaterialsPage approvedOnly selectedProductIds={['other-product']} selectedVideoIds={[]} listVideos={listVideos} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} />);
    await screen.findByText('当前选中的商品暂无匹配的视频素材');
    expect(listVideos).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['other-product'] }));
    expect(screen.queryByTestId('video.scope.library')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /可用素材去投流/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('video.card.imported')).not.toBeInTheDocument();
  });

  it('未勾选素材时底部主按钮直接启动全量入库，勾选后才进入裂变确认', async () => {
    const onBulkDownload = vi.fn();
    const { unmount } = render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={[]} listVideos={vi.fn().mockResolvedValue([material])} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} onBulkDownload={onBulkDownload} />);
    await screen.findByTestId('video.card.imported');
    const bulk = screen.getByTestId('video.bulk-download-footer');
    expect(bulk).toHaveTextContent('批量下载并上传全部未入库视频');
    expect(screen.queryByTestId('video.confirm')).not.toBeInTheDocument();
    fireEvent.click(bulk);
    expect(onBulkDownload).toHaveBeenCalledOnce();

    unmount();
    render(<VideoMaterialsPage selectedProductIds={[]} selectedVideoIds={['imported']} listVideos={vi.fn().mockResolvedValue([material])} onSelectedVideoIdsChange={vi.fn()} onConfirm={vi.fn()} onBulkDownload={onBulkDownload} />);
    await screen.findByTestId('video.card.imported');
    expect(screen.getByTestId('video.confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('video.bulk-download-footer')).not.toBeInTheDocument();
  });
});
