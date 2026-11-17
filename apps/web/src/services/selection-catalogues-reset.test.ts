import { describe, expect, it, vi } from 'vitest';
import { createServerApi } from './server-api';
import { buyinHotVideos } from './buyin-hot-videos';

const response = (data: unknown) => new Response(JSON.stringify({ data, error: null }), { status: 200 });
const filters = { keyword: '', platform: '全部平台', sort: 'rank', favoriteOnly: false } as const;

describe('workspace catalogue reset', () => {
  it('keeps a reset list empty instead of adding historical static videos', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ items: [], includeLegacyCatalogue: false }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    expect(await api.videos.list(filters)).toEqual([]);
  });

  it('still displays newly imported server videos after a reset', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ items: [{
      id: 'fresh-video', productId: 'fresh-product', title: 'Fresh video',
      metadata: { sourceUrl: 'https://www.douyin.com/video/123' },
    }], includeLegacyCatalogue: false }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    const videos = await api.videos.list(filters);
    expect(videos.map((video) => video.id)).toEqual(['fresh-video']);
    expect(videos[0].sourceUrl).toBe('https://www.douyin.com/video/123');
  });

  it('preserves the legacy catalogue in workspaces without a reset policy', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ items: [] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    expect(await api.videos.list(filters)).toHaveLength(buyinHotVideos.length);
  });

  it('does not revive undated legacy videos for an explicit period', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response({ items: [] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });

    expect(await api.videos.list({ ...filters, period: '近7天' })).toEqual([]);
    expect(await api.videos.list({ ...filters, period: '近30天' })).toEqual([]);
  });

  it('does not treat legacy videos with unknown duration as short videos', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response({ items: [] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });

    for (const duration of ['15秒以内', '15-30秒', '30-60秒', '60秒以上']) {
      expect(await api.videos.list({ ...filters, period: '全部周期', duration })).toEqual([]);
    }
    expect(await api.videos.list({ ...filters, period: '全部周期', duration: '全部时长' })).toHaveLength(buyinHotVideos.length);
  });

  it('does not revive the legacy catalogue when the workspace API is unavailable', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('Service unavailable'));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    await expect(api.videos.list(filters)).rejects.toThrow('Service unavailable');
  });
});
