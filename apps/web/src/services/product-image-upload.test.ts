import { afterEach, describe, expect, it, vi } from 'vitest';
import { originalFissionApi } from './fission-pipeline-api';

vi.mock('./api-config', () => ({ apiBaseUrl: 'https://platform.example/' }));
const response = (body: unknown, status = 201) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('product image uploads through the public platform', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp'])('sends %s bytes in one authenticated platform request', async type => {
    const file = new File(['image'], 'product', { type });
    const fetcher = vi.fn().mockResolvedValue(response({ data: { id: 'asset-id',resourceCenter:{saved:true,itemId:'r1'} }, error: null }));
    vi.stubGlobal('fetch', fetcher);
    expect(await originalFissionApi.uploadImage(file)).toBe('asset-id');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://platform.example/api/v1/assets/images', {
      method: 'POST', credentials: 'include', signal:undefined, headers: { 'Content-Type': type,'X-Upload-Attempt-Id':expect.any(String) }, body: file,
    });
  });

  it('rejects empty, oversized and unsupported images before transfer', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    for (const file of [new File([], 'empty.jpg', { type: 'image/jpeg' }),
      new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.jpg', { type: 'image/jpeg' }),
      new File(['svg'], 'image.svg', { type: 'image/svg+xml' })]) {
      await expect(originalFissionApi.uploadImage(file)).rejects.toThrow('8MB');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('surfaces storage failures and does not automatically repeat writes', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ error: { message: '图片存储服务暂时不可用，请稍后重试' } }, 503));
    vi.stubGlobal('fetch', fetcher);
    await expect(originalFissionApi.uploadImage(new File(['jpg'], 'product.jpg', { type: 'image/jpeg' }))).rejects.toThrow('图片存储服务暂时不可用');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('shows a readable connection error instead of Failed to fetch', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')); vi.stubGlobal('fetch', fetcher);
    await expect(originalFissionApi.uploadImage(new File(['jpg'], 'product.jpg', { type: 'image/jpeg' }))).rejects.toThrow('网络连接暂时中断');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('handles an HTML gateway rejection without a JSON parsing exception', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Too large</html>', { status: 413 })));
    await expect(originalFissionApi.uploadImage(new File(['jpg'], 'product.jpg', { type: 'image/jpeg' }))).rejects.toThrow('HTTP 413');
  });
});
