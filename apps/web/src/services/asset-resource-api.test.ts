import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveAssetToResourceCenter } from './asset-resource-api';

vi.mock('./api-config', () => ({ apiBaseUrl: 'https://platform.example/' }));
afterEach(() => vi.unstubAllGlobals());

describe('asset resource center actions', () => {
  it('saves an asset idempotently through the authenticated asset endpoint', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { id: 'asset-1' }, error: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    await saveAssetToResourceCenter('asset-1', '商品图片');
    expect(fetcher).toHaveBeenCalledWith('https://platform.example/api/v1/assets/asset-1/resource-center', expect.objectContaining({ method: 'POST', credentials: 'include', body: JSON.stringify({ title: '商品图片' }) }));
  });
  it('does not hide server failures behind a success result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: '保存失败' } }), { status: 409 })));
    await expect(saveAssetToResourceCenter('asset-1')).rejects.toThrow('保存失败');
  });
});
