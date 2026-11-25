import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoUploadAttempt, resourceCenterApi } from './resource-center-api';
vi.mock('./api-config', () => ({ apiBaseUrl: 'https://platform.example/' }));
const response = (data: unknown, status = 200) => new Response(JSON.stringify({ data, error: status >= 400 ? { message: '请求失败' } : null }), { status });
afterEach(() => vi.unstubAllGlobals());
describe('resource center API', () => {
  it('retries lost asset acknowledgments without uploading bytes again',async()=>{
    const file=new File(['video'],'x.mp4',{type:'video/mp4'}),attempt=createVideoUploadAttempt(file,'视频');
    const fetcher=vi.fn().mockResolvedValueOnce(response({url:'https://storage.example/upload',provider:'s3',bucket:'test',objectKey:'uploads/x.mp4'}))
      .mockResolvedValueOnce(new Response('',{status:200})).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(response({id:'a1',resourceCenter:{saved:true,itemId:'r1'}})).mockResolvedValueOnce(response({id:'v1'}));
    vi.stubGlobal('fetch',fetcher);
    await expect(resourceCenterApi.uploadVideo(file,'视频',undefined,undefined,attempt)).rejects.toThrow();
    const result=await resourceCenterApi.uploadVideo(file,'视频',undefined,undefined,attempt);
    expect(result.warning).toBeUndefined();expect(fetcher).toHaveBeenCalledTimes(5);
    expect(fetcher.mock.calls[2][1].body).toBe(fetcher.mock.calls[3][1].body);
    expect(fetcher.mock.calls[2][1].headers['X-Upload-Attempt-Id']).toBe(attempt.id);
    expect(fetcher.mock.calls[3][1].headers['X-Upload-Attempt-Id']).toBe(attempt.id);
  });
  it('retries only material registration after a lost material response',async()=>{
    const file=new File(['video'],'x.mp4',{type:'video/mp4'}),attempt=createVideoUploadAttempt(file,'视频');
    const fetcher=vi.fn().mockResolvedValueOnce(response({url:'https://storage.example/upload',provider:'s3',bucket:'test',objectKey:'uploads/x.mp4'}))
      .mockResolvedValueOnce(new Response('',{status:200})).mockResolvedValueOnce(response({id:'a1',resourceCenter:{saved:true,itemId:'r1'}}))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(response({id:'v1'}));
    vi.stubGlobal('fetch',fetcher);
    expect((await resourceCenterApi.uploadVideo(file,'视频',undefined,undefined,attempt)).warning).toBeTruthy();
    expect((await resourceCenterApi.uploadVideo(file,'视频',undefined,undefined,attempt)).warning).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(5);expect(fetcher.mock.calls[4][0]).toContain('/video-materials');
    expect(fetcher.mock.calls[3][1].body).toBe(fetcher.mock.calls[4][1].body);
    await resourceCenterApi.uploadVideo(file,'视频',undefined,undefined,attempt);expect(fetcher).toHaveBeenCalledTimes(5);
    await expect(resourceCenterApi.uploadVideo(file,'修改名称',undefined,undefined,attempt)).rejects.toThrow('上传参数已变化');
  });
  it('uses read-only diagnostic queries and a separate cancellable index-only repair request',async()=>{
    const fetcher=vi.fn().mockImplementation(async()=>response({repaired:true}));vi.stubGlobal('fetch',fetcher);
    const signal=new AbortController().signal;
    await resourceCenterApi.health(signal);await resourceCenterApi.healthIssues('snapshot','cursor',signal);await resourceCenterApi.repairGeneration('task/a',signal);
    expect(fetcher.mock.calls[0][0]).toBe('https://platform.example/api/v1/resource-center/health');
    const url=new URL(fetcher.mock.calls[1][0]);expect(url.searchParams.get('kind')).toBe('snapshot');expect(url.searchParams.get('pageSize')).toBe('20');expect(url.searchParams.get('after')).toBe('cursor');
    expect(fetcher.mock.calls[2][0]).toBe('https://platform.example/api/v1/resource-center/generation/task%2Fa/repair');
    expect(fetcher.mock.calls[2][1]).toMatchObject({method:'POST',credentials:'include',signal,body:'{}'});
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('method');
  });
  it('encodes server filters and cursor and passes cancellation signals', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ items: [], total: 0 })); vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    await resourceCenterApi.list({ category: 'image', q: '商品 & 图片', source: 'upload', sort: 'oldest' }, 'cursor+a=', signal);
    const url = new URL(fetcher.mock.calls[0][0]);
    expect(url.searchParams.get('q')).toBe('商品 & 图片'); expect(url.searchParams.get('cursor')).toBe('cursor+a=');
    expect(url.searchParams.get('pageSize')).toBe('24'); expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: 'include', signal });
  });
  it('validates unsupported/empty images without sending network traffic', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await expect(resourceCenterApi.uploadImage(new File([], 'x.png', { type: 'image/png' }), 'x')).rejects.toThrow('8MB');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires a committed archive acknowledgment, not merely an uploaded file', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ id: 'a1' })));
    await expect(resourceCenterApi.uploadImage(new File(['x'], 'x.png', { type: 'image/png' }), 'x')).rejects.toThrow('尚未确认归档');
  });
  it('commits initial title atomically and never sends a rename for reused image', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'a1', resourceCenter: { saved: true, itemId: 'r1' } })).mockResolvedValueOnce(response(null, 500));
    vi.stubGlobal('fetch', fetcher);
    const result = await resourceCenterApi.uploadImage(new File(['x'], 'x.png', { type: 'image/png' }), '商品');
    expect(result.resourceCenter.saved).toBe(true); expect(result.warning).toBeUndefined();
    expect(fetcher).toHaveBeenCalledOnce();expect(fetcher.mock.calls[0][1].headers['X-Resource-Title']).toBe(encodeURIComponent('商品'));
  });
  it('allows product-less video upload, reports partial business registration failures honestly', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ url: 'https://storage.example/upload', provider: 's3', bucket: 'test', objectKey: 'uploads/x.mp4' })).mockResolvedValueOnce(new Response('', { status: 200 })).mockResolvedValueOnce(response({ id: 'a1', resourceCenter: { saved: true, itemId: 'r1' } })).mockResolvedValueOnce(response(null, 500));
    vi.stubGlobal('fetch', fetcher);
    const result = await resourceCenterApi.uploadVideo(new File(['x'], 'x.mp4', { type: 'video/mp4' }), '视频');
    expect(JSON.parse(fetcher.mock.calls[3][1].body)).not.toHaveProperty('productId');
    expect(result.resourceCenter.itemId).toBe('r1'); expect(result.warning).toContain('业务素材登记失败');
  });
  it('does not register or archive a failed storage upload', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ url: 'https://storage.example/upload', provider: 's3', bucket: 'test', objectKey: 'x.mp4' })).mockResolvedValueOnce(new Response('', { status: 507 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(resourceCenterApi.uploadVideo(new File(['x'], 'x.mp4', { type: 'video/mp4' }), 'x')).rejects.toThrow('存储空间不足');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('stops chained registration when the upload scope is cancelled', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn().mockResolvedValueOnce(response({ url: 'https://storage.example/upload', provider: 's3', bucket: 'test', objectKey: 'x.mp4' }))
      .mockImplementationOnce(async () => { controller.abort(); return new Response('', { status: 200 }); });
    vi.stubGlobal('fetch', fetcher);
    await expect(resourceCenterApi.uploadVideo(new File(['x'], 'x.mp4', { type: 'video/mp4' }), 'x', undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1].signal).toBe(controller.signal);
    expect(fetcher.mock.calls[1][1].signal).toBe(controller.signal);
  });
});

