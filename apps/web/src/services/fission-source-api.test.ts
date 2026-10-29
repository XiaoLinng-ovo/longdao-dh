import { describe, expect, it, vi } from 'vitest';
import { createServerApi } from './server-api';
import { buyinHotVideos } from './buyin-hot-videos';

const material = buyinHotVideos[0];
const productId = '11111111-1111-4111-8111-111111111111';
const selectedId = 'doubao-baiying:test-product';
const context = { selectedId, productId, externalId: selectedId, title: material.productName,
  categoryPath: ['家居日用'], sourceProductId: material.productId.replace('buyin-product-', ''),
  productUrl: material.productUrl, allowTitleMatch: true };
const response = (data: unknown) => new Response(JSON.stringify({ data, error: null }), { status: 200 });

describe('裂变源素材接口', () => {
  it('将采集素材关联到平台商品 UUID，不使用无关历史首个商品', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ products: [
      { ...context, selectedId: 'unrelated', productId: '22222222-2222-4222-8222-222222222222', sourceProductId: '999', productUrl: null },
      context,
    ] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    const source = await api.videos.getFissionSource(material.id, ['unrelated', selectedId]);
    expect(source.productId).toBe(productId);
    expect(source.material.id).toBe(material.id);
    expect(source.material.sourceUrl).toBe(material.sourceUrl);
    expect(source.material.matchedProductIds).toEqual([selectedId]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].body).toBe(JSON.stringify({ productIds: ['unrelated', selectedId] }));
  });

  it('按 ID 读取服务端源素材，不依赖列表第一页', async () => {
    const videoId = '33333333-3333-4333-8333-333333333333';
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({
      id: videoId, productId, title: '服务端源视频', creatorName: '达人', platform: '抖音',
      views: 100, conversionRate: 1, durationSeconds: 30, reviewStatus: 'approved', metadata: {},
    })).mockResolvedValueOnce(response({ products: [context] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    expect(await api.videos.getFissionSource(videoId, [selectedId])).toMatchObject({ productId, material: { id: videoId } });
    expect(fetchImpl.mock.calls[0][0]).toBe(`https://api.test/api/v1/video-materials/${videoId}`);
  });

  it('关联失败时明确阻止，不提交到无关商品', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ products: [{ ...context, sourceProductId: '999', productUrl: null }] }));
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    await expect(api.videos.getFissionSource(material.id, [selectedId])).rejects.toThrow('没有可靠关联');
  });

  it('已删除素材不退回到列表第一个视频', async () => {
    const fetchImpl = vi.fn();
    const api = createServerApi({ baseUrl: 'https://api.test', fetchImpl });
    await expect(api.videos.getFissionSource('deleted-video', [selectedId])).rejects.toThrow('已不存在');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
