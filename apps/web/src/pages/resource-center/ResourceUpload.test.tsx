import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceUpload } from './ResourceUpload';
import { resourceCenterApi } from '../../services/resource-center-api';

const { notify, products } = vi.hoisted(() => ({ notify: vi.fn(), products: vi.fn() }));
vi.mock('../../app/usePlatformState', () => ({ useOptionalPlatformState: () => ({ notify }) }));
vi.mock('../../services/data/platform-data-provider', () => ({ usePlatformDataContext: () => ({ client: { products: { list: products } } }) }));
vi.mock('../../services/resource-center-api', async original => ({ ...await original<typeof import('../../services/resource-center-api')>(), resourceCenterApi: { uploadVideo: vi.fn(), uploadImage: vi.fn() } }));

function setup() {
  const saved = vi.fn(), close = vi.fn();
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(<QueryClientProvider client={cache}><ResourceUpload kind="video" scope="qa" onSaved={saved} onClose={close}/></QueryClientProvider>);
  const file = new File(['fixture'], 'original.mp4', { type: 'video/mp4' });
  fireEvent.change(screen.getByLabelText('视频文件'), { target: { files: [file] } });
  return { ...view, file, saved, close };
}
beforeEach(() => { vi.resetAllMocks(); products.mockResolvedValue([]); });
describe('resource upload recovery', () => {
  it('keeps a partially registered video open and retries with the same upload attempt', async () => {
    vi.mocked(resourceCenterApi.uploadVideo).mockImplementationOnce(async (_file, _title, _product, _signal, attempt) => {
      attempt!.uploaded = true;
      return { resourceCenter: { saved: true, itemId: 'r1', outcome: 'new' }, warning: '视频已保存到资源中心，但业务素材登记失败；请勿重复上传文件' };
    }).mockResolvedValue({ resourceCenter: { saved: true, itemId: 'r1', outcome: 'new' } });
    const view = setup();
    fireEvent.submit(screen.getByRole('button', { name: '上传' }).closest('form')!);
    const retry = await screen.findByRole('button', { name: '重试登记' });
    expect(view.saved).not.toHaveBeenCalled(); expect(view.close).not.toHaveBeenCalled();
    expect(screen.getByLabelText('资源名称')).toHaveValue('original'); expect(screen.getByLabelText('资源名称')).toBeDisabled();
    expect(screen.getByLabelText('视频文件')).not.toBeDisabled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('登记失败'), expect.objectContaining({ tone: 'error', duration: 3500 }));
    const first = vi.mocked(resourceCenterApi.uploadVideo).mock.calls[0];
    fireEvent.submit(retry.closest('form')!); await waitFor(() => expect(view.saved).toHaveBeenCalledTimes(1));
    const second = vi.mocked(resourceCenterApi.uploadVideo).mock.calls[1];
    expect(second[0]).toBe(view.file); expect(second[4]).toBe(first[4]); expect(second[4]?.uploaded).toBe(true);
  });
  it('preserves the file and name after a failed upload and restores submit', async () => {
    vi.mocked(resourceCenterApi.uploadVideo).mockRejectedValueOnce(Error('存储暂不可用'));
    const view = setup(); fireEvent.submit(screen.getByRole('button', { name: '上传' }).closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('存储暂不可用');
    expect(screen.getByLabelText('资源名称')).toHaveValue('original'); expect(screen.getByRole('button', { name: '上传' })).not.toBeDisabled();
    expect(vi.mocked(resourceCenterApi.uploadVideo).mock.calls[0][0]).toBe(view.file);
  });
  it('aborts and suppresses late failures after unmount', async () => {
    let reject!: (error: Error) => void;
    vi.mocked(resourceCenterApi.uploadVideo).mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    const view = setup(); fireEvent.submit(screen.getByRole('button', { name: '上传' }).closest('form')!);
    const signal = vi.mocked(resourceCenterApi.uploadVideo).mock.calls[0][3]!;
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => reject(Error('late'))); expect(notify).not.toHaveBeenCalled(); expect(view.saved).not.toHaveBeenCalled();
  });
});
