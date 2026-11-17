import { describe, expect, it, vi } from 'vitest';
import { createServerApi } from './server-api';

const response = (data: unknown, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => ({ data, error: status >= 400 ? { message: 'Unavailable' } : null }),
}) as Response;

describe('platform flow contracts', () => {
  it('uploads bytes before creating the asset and pending video material', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ url: 'https://storage.test/upload', provider: 'minio', bucket: 'assets', objectKey: 'ws/uploads/test.mp4' }))
      .mockResolvedValueOnce(response(null))
      .mockResolvedValueOnce(response({ id: 'asset1' }, 201))
      .mockResolvedValueOnce(response({ id: 'video1', productId: 'product1', assetId: 'asset1', title: 'Test video', reviewStatus: 'pending' }, 201));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const file = new File(['video'], 'test.mp4', { type: 'video/mp4' });
    const video = await api.assets.uploadVideo(file, 'product1', ' Test video ');
    expect(video.id).toBe('video1');
    expect(fetchMock.mock.calls[1]).toEqual(['https://storage.test/upload', expect.objectContaining({ method: 'PUT', body: file })]);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toMatchObject({ objectKey: 'ws/uploads/test.mp4', byteSize: 5 });
    expect(JSON.parse(fetchMock.mock.calls[3][1].body as string)).toMatchObject({ productId: 'product1', assetId: 'asset1', title: 'Test video' });
  });

  it('does not register any material when file upload fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ url: 'https://storage.test/upload' }))
      .mockResolvedValueOnce(response(null, 503));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(api.assets.uploadVideo(new File(['video'], 'test.mp4', { type: 'video/mp4' }), 'product1', 'Test')).rejects.toThrow('文件上传失败');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('loads all asset pages while the retired video-review list stays disabled', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      const page = Number(parsed.searchParams.get('page'));
      return response({ items: [{ id: `item-${page}`, title: 'Test', reviewStatus: 'pending' }], pageInfo: { hasNextPage: page === 1 } });
    });
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await api.reviews.listVideos()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await api.assets.list()).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => new URL(url).searchParams.get('pageSize') === '100')).toBe(true);
  });

  it('never replaces unavailable approved videos with unreviewed imported links', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(null, 503));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(api.videos.list({ reviewStatus: 'approved', keyword: '', platform: '全部平台', sort: 'rank', favoriteOnly: false })).rejects.toThrow('Unavailable');
  });
  it('loads subsequent pages for resource and campaign detail lists with no UI pager', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      const page = Number(parsed.searchParams.get('page'));
      return response({ items: [{ id: 'row-' + page, name: 'Record', productId: 'p1', status: 'paid', budget: 10, gmv: 0, roi: 0 }], pageInfo: { hasNextPage: page === 1 } });
    });
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const loaders = [() => api.workflows.list(), () => api.categories.list(), () => api.channels.list(), () => api.creators.list(), () => api.orders.list(), () => api.budgets.list(), () => api.campaigns.orders('c1'), () => api.campaigns.attributions('c1')];
    for (const load of loaders) expect(await load()).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(16);
  });
});
