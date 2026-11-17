import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReferenceImagePreview } from './ReferenceImagePreview';

const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});
afterAll(() => {
  for (const [name, descriptor] of Object.entries({ showModal, close })) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  }
});

const fetchImage = vi.fn<typeof fetch>();
const createUrl = vi.fn(() => 'blob:private-image');
const revokeUrl = vi.fn();
const decode = vi.fn<() => Promise<void>>();
function imageResponse() {
  return new Response('image bytes', { headers: { 'content-type': 'image/png' } });
}

describe('参考图大图预览', () => {
  beforeEach(() => {
    fetchImage.mockReset().mockImplementation(async () => imageResponse());
    decode.mockReset().mockResolvedValue(undefined);
    createUrl.mockClear();
    revokeUrl.mockClear();
    vi.stubGlobal('fetch', fetchImage);
    vi.stubGlobal('Image', class { decode = decode; });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each(['商品主图', '真实商品图片 1', '复刻参考图 1'])('%s 带凭证加载一次，缩略图和大图复用已验证的图片', async alt => {
    render(<ReferenceImagePreview src="/private/image" alt={alt} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const thumbnail = await screen.findByAltText(alt);
    const trigger = screen.getByRole('button', { name: `查看大图：${alt}` });
    expect(fetchImage).toHaveBeenCalledWith('/private/image', expect.objectContaining({ credentials: 'include' }));
    expect(thumbnail).toHaveAttribute('src', 'blob:private-image');
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: alt })).toBeInTheDocument();
    expect(screen.getByAltText(`${alt}大图`)).toHaveAttribute('src', 'blob:private-image');
    expect(fetchImage).toHaveBeenCalledOnce();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: '关闭大图' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
    expect(trigger).toHaveFocus();
  });
  it('弹窗内容不关闭大图，点击遮罩或取消关闭大图', async () => {
    render(<ReferenceImagePreview src="/image" alt="商品主图" />);
    await screen.findByAltText('商品主图');
    const trigger = screen.getByRole('button', { name: '查看大图：商品主图' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByAltText('商品主图大图'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(trigger);
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { bubbles: false, cancelable: true }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('组件卸载时恢复已有的页面滚动状态并释放图片地址', async () => {
    document.body.style.overflow = 'auto';
    const { unmount } = render(<ReferenceImagePreview src="/image" alt="商品主图" />);
    await screen.findByAltText('商品主图');
    fireEvent.click(screen.getByRole('button', { name: '查看大图：商品主图' }));
    unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:private-image');
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });
  it.each([
    [401, '登录已失效，请重新登录后再试'],
    [403, '当前账号没有权限查看此图片'],
    [404, '参考图不可用，请重新上传'],
    [503, '图片暂时无法读取，请重试'],
    [200, '预览接口未返回有效图片，请重试'],
  ])('处理 HTTP %s 响应，弹窗显示原因和重新加载按钮', async (status, message) => {
    fetchImage.mockResolvedValueOnce(new Response('<html>not an image</html>', { status, headers: { 'content-type': 'text/html' } }));
    render(<ReferenceImagePreview src="/image" alt="参考图" />);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(createUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看大图：参考图' }));
    const dialog = within(screen.getByRole('dialog', { name: '参考图' }));
    expect(dialog.getByRole('status')).toHaveTextContent(message);
    expect(dialog.getByRole('button', { name: '重新加载图片' })).toHaveAttribute('aria-disabled', 'false');
    expect(dialog.queryByRole('img')).not.toBeInTheDocument();
    expect(fetchImage).toHaveBeenCalledOnce();
  });
  it('损坏图片不会被展示，点击重试后可恢复预览', async () => {
    decode.mockRejectedValueOnce(new Error('decoding failed'));
    render(<ReferenceImagePreview src="/image" alt="参考图" />);
    expect(await screen.findByText('图片格式不受支持或文件已损坏，请更换参考图')).toBeInTheDocument();
    expect(revokeUrl).toHaveBeenCalledWith('blob:private-image');
    fireEvent.click(screen.getByRole('button', { name: '重新加载：参考图' }));
    expect(await screen.findByAltText('参考图')).toBeInTheDocument();
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['PRODUCT_MAIN_IMAGE_UNAVAILABLE', '商品没有有效主图，请上传商品参考图'],
    ['PRODUCT_MAIN_IMAGE_FETCH_FAILED', '商品主图源暂时无法读取，请重新加载；仍失败时可上传商品参考图'],
    ['PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE', '商品主图存储暂时不可用，请稍后重新加载'],
    ['PRODUCT_MAIN_IMAGE_CHANGED', '商品主图已更新，请重新加载'],
  ])('主图错误 %s 展示明确原因并支持重新加载恢复', async (code, message) => {
    fetchImage.mockResolvedValueOnce(Response.json({ error: { code, message: 'private upstream URL' } }, { status: 503 }));
    render(<ReferenceImagePreview src="/image" alt="商品主图" />);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('private upstream URL')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载：商品主图' }));
    expect(await screen.findByAltText('商品主图')).toBeInTheDocument();
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });
  it('未知错误不回显服务端原始详情，认证错误优先', async () => {
    fetchImage.mockResolvedValueOnce(Response.json({ error: { code: 'UNKNOWN', message: 'private upstream URL' } }, { status: 503 }));
    const { rerender } = render(<ReferenceImagePreview src="/unknown" alt="参考图" />);
    expect(await screen.findByText('图片暂时无法读取，请重试')).toBeInTheDocument();
    fetchImage.mockResolvedValueOnce(Response.json({ error: { code: 'PRODUCT_MAIN_IMAGE_FETCH_FAILED' } }, { status: 401 }));
    rerender(<ReferenceImagePreview src="/expired" alt="参考图" />);
    expect(await screen.findByText('登录已失效，请重新登录后再试')).toBeInTheDocument();
    expect(screen.queryByText('private upstream URL')).not.toBeInTheDocument();
  });
  it('存储满时仍展示真实主图并如实提示尚未持久保存', async () => {
    fetchImage.mockResolvedValueOnce(new Response('image bytes', { headers: {
      'content-type': 'image/jpeg', 'x-reference-cache': 'source-only', 'x-reference-cache-warning': 'STORAGE_CAPACITY_EXCEEDED',
    } }));
    render(<ReferenceImagePreview src="/image" alt="商品主图" />);
    expect(await screen.findByAltText('商品主图')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('图片已加载，但存储空间不足，尚未持久保存');
    fireEvent.click(screen.getByRole('button', { name: '查看大图：商品主图' }));
    expect(screen.getByAltText('商品主图大图')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载图片' }));
    await within(screen.getByRole('dialog')).findByAltText('商品主图大图');
    expect(screen.queryByText(/尚未持久保存/)).not.toBeInTheDocument();
  });
  it('弹窗里的图片加载失败时显示可操作的提示', async () => {
    render(<ReferenceImagePreview src="/image" alt="参考图" />);
    await screen.findByAltText('参考图');
    fireEvent.click(screen.getByRole('button', { name: '查看大图：参考图' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.error(dialog.getByAltText('参考图大图'));
    expect(dialog.queryByRole('img')).not.toBeInTheDocument();
    expect(dialog.getByRole('status')).toHaveTextContent('文件已损坏');
    fireEvent.click(dialog.getByRole('button', { name: '重新加载图片' }));
    expect(await dialog.findByAltText('参考图大图')).toBeInTheDocument();
  });
  it('首次读取失败后可在同一弹窗重新请求，加载中不会重复请求', async () => {
    let resolveRetry!: (response: Response) => void;
    fetchImage.mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve; }));
    render(<ReferenceImagePreview src="/image" alt="参考图" />);
    await screen.findByText('图片暂时无法读取，请重试');
    const trigger = screen.getByRole('button', { name: '查看大图：参考图' });
    fireEvent.click(trigger);
    const modal = screen.getByRole('dialog');
    const dialog = within(modal);
    const reload = dialog.getByRole('button', { name: '重新加载图片' });
    fireEvent.click(reload);
    expect(dialog.getByRole('status')).toHaveTextContent('图片加载中');
    expect(reload).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(reload);
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(fetchImage).toHaveBeenLastCalledWith('/image', expect.objectContaining({ credentials: 'include', cache: 'no-store' }));
    await act(async () => { resolveRetry(imageResponse()); });
    expect(dialog.getByAltText('参考图大图')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBe(modal);
    expect(reload).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(dialog.getByRole('button', { name: '关闭大图' }));
    expect(trigger).toHaveFocus();
  });
  it('换图时终止旧请求，迟到的旧响应不会覆盖新图', async () => {
    let resolveOld!: (response: Response) => void;
    fetchImage.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const { rerender } = render(<ReferenceImagePreview src="/old" alt="旧图" />);
    rerender(<ReferenceImagePreview src="/new" alt="新图" />);
    expect(fetchImage.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(await screen.findByAltText('新图')).toBeInTheDocument();
    await act(async () => { resolveOld(imageResponse()); });
    expect(createUrl).toHaveBeenCalledOnce();
    expect(screen.getByAltText('新图')).toBeInTheDocument();
  });
  it('超时后终止请求并提示重试', () => {
    vi.useFakeTimers();
    fetchImage.mockImplementationOnce(() => new Promise(() => {}));
    render(<ReferenceImagePreview src="/image" alt="参考图" />);
    expect(screen.getByRole('status')).toHaveTextContent('图片加载中');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(fetchImage.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('图片加载超时');
    expect(screen.getByRole('button', { name: '重新加载：参考图' })).toBeEnabled();
  });
});
