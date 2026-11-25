import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourcePickerButton, resourceReuseBlocker } from './ResourcePickerButton';
import { resourceCenterApi, type ResourceItem, type ResourcePage } from '../services/resource-center-api';

vi.mock('../services/resource-center-api', async original => ({ ...await original<typeof import('../services/resource-center-api')>(), resourceCenterApi: { list: vi.fn(), resolve: vi.fn() } }));
const item = (id: string, extra: Partial<ResourceItem> = {}): ResourceItem => ({
  id, title: id, category: 'image', assetId: `asset-${id}`, materialId: null, generationTaskId: null, variantIndex: null, subtype: null,
  productId: null, savedAt: '', createdAt: '', coverUrl: null, sources: [], favorite: false, liked: false,
  width: 32, height: 32, durationSeconds: null, mimeType: 'image/png', byteSize: 100, status: 'ready',
  permittedActions: { preview: true, download: true, openWorkspace: false }, ...extra,
});
const page = (items: ResourceItem[], cursor: string | null = null): ResourcePage => ({ items, total: items.length, pageInfo: { hasMore: Boolean(cursor), nextCursor: cursor } });
const list = vi.mocked(resourceCenterApi.list), resolve = vi.mocked(resourceCenterApi.resolve);
const open = () => fireEvent.click(screen.getByRole('button', { name: '从资源中心选择' }));
const select = (id: string) => fireEvent.click(screen.getByLabelText(`选择：${id}`));
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '使用所选资源' }));
beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  list.mockResolvedValue(page([item('甲'), item('乙'), item('待入库', { status: 'pending' })]));
  resolve.mockImplementation(async ids => ({ items: ids.map(id => ({ resourceId: id, assetId: `asset-${id}`, title: id })) }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('resource reuse picker', () => {
  it('resolves selected image assets without uploading bytes and restores focus', async () => {
    const onSelect = vi.fn(); render(<ResourcePickerButton purpose="reference-image" onSelect={onSelect} />); open();
    await screen.findByLabelText('选择：甲'); select('甲'); confirm();
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith([{ resourceId: '甲', assetId: 'asset-甲', title: '甲' }], expect.any(AbortSignal)));
    expect(resolve).toHaveBeenCalledWith(['甲'], 'reference-image', {}, expect.any(AbortSignal));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '从资源中心选择' })).toHaveFocus();
  });
  it('enforces limits, excludes duplicate group members, and shows unavailable reasons', async () => {
    list.mockResolvedValue(page([item('甲'), item('乙'), item('丙'), item('重复', { assetIds: ['existing'] }), item('待入库', { assetId: null, status: 'pending' })]));
    render(<ResourcePickerButton purpose="reference-image" maxItems={2} excludedAssetIds={['existing']} onSelect={vi.fn()} />); open();
    await screen.findByLabelText('选择：甲'); select('甲'); select('乙');
    expect(screen.getByLabelText('选择：丙')).toBeDisabled();
    expect(screen.getByLabelText('选择：重复')).toBeDisabled();
    expect(screen.getByLabelText('选择：待入库')).toBeDisabled();
    expect(screen.getByText('已选择')).toBeInTheDocument();
    select('甲'); expect(screen.getByLabelText('选择：丙')).toBeEnabled();
  });
  it('replaces a single selection, previews it, and requires brand rights', async () => {
    render(<ResourcePickerButton purpose="brand-image" onSelect={vi.fn()} />); open();
    await screen.findByLabelText('选择：甲'); select('甲'); select('乙');
    expect(screen.getByLabelText('选择：甲')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '预览：乙' }));
    expect(screen.getByAltText('乙')).toHaveAttribute('src', expect.stringContaining('/assets/asset-%E4%B9%99/content'));
    expect(screen.getByRole('button', { name: '使用所选资源' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('我确认拥有所选图片的使用权')); confirm();
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(['乙'], 'brand-image', { rightsConfirmed: true }, expect.any(AbortSignal)));
  });
  it('preserves reference-video selection across video and AI tabs', async () => {
    list.mockImplementation(async filters => page([item(filters.category, { category: filters.category, mimeType: 'video/mp4' })]));
    const onSelect = vi.fn(); render(<ResourcePickerButton purpose="reference-video" maxItems={3} recreationSessionId="session" onSelect={onSelect} />); open();
    await screen.findByLabelText('选择：video'); select('video'); fireEvent.click(screen.getByRole('button', { name: 'AI 视频' }));
    await screen.findByLabelText('选择：ai-video'); select('ai-video');
    fireEvent.click(screen.getByLabelText('我确认拥有所选视频的使用权')); confirm();
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(['video', 'ai-video'], 'reference-video', { recreationSessionId: 'session', rightsConfirmed: true }, expect.any(AbortSignal)));
  });
  it('requires both original identity and rights and uses the original-specific callback', async () => {
    list.mockResolvedValue(page([item('原视频', { category: 'video', mimeType: 'video/mp4' })]));
    const onSelect = vi.fn(); render(<ResourcePickerButton purpose="original-video" originalTitle="采集素材" onSelect={onSelect} />); open();
    await screen.findByLabelText('选择：原视频'); select('原视频');
    fireEvent.click(screen.getByLabelText('我确认拥有所选视频的使用权'));
    expect(screen.getByRole('button', { name: '使用所选资源' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/我确认该文件就是「采集素材」/)); confirm();
    await waitFor(() => expect(onSelect).toHaveBeenCalledOnce()); expect(resolve).not.toHaveBeenCalled();
  });
  it('keeps callback errors visible and permits a deliberate retry', async () => {
    const onSelect = vi.fn().mockRejectedValueOnce(new Error('原视频不匹配')).mockResolvedValueOnce(undefined);
    render(<ResourcePickerButton purpose="reference-image" onSelect={onSelect} />); open();
    await screen.findByLabelText('选择：甲'); select('甲'); confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('原视频不匹配');
    expect(screen.getByRole('dialog')).toBeInTheDocument(); confirm();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); expect(onSelect).toHaveBeenCalledTimes(2);
  });
  it('locks duplicate confirmation and ignores late results after context switches', async () => {
    let finish!: (value: Awaited<ReturnType<typeof resourceCenterApi.resolve>>) => void;
    resolve.mockImplementation(() => new Promise(done => { finish = done; }));
    const onSelect = vi.fn(); const view = render(<ResourcePickerButton purpose="reference-image" contextKey="one" onSelect={onSelect} />); open();
    await screen.findByLabelText('选择：甲'); select('甲'); confirm();
    fireEvent.click(screen.getByRole('button', { name: '正在引用…' })); expect(resolve).toHaveBeenCalledOnce();
    const signal = resolve.mock.calls[0][3]!;
    view.rerender(<ResourcePickerButton purpose="reference-image" contextKey="two" onSelect={onSelect} />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ items: [{ resourceId: '甲', assetId: 'asset-甲', title: '甲' }] }));
    expect(onSelect).not.toHaveBeenCalled(); expect(document.body.style.overflow).toBe('');
  });
  it('loads more results and debounces search with source filtering', async () => {
    list.mockResolvedValueOnce(page([item('甲')], 'next')).mockResolvedValue(page([item('乙')]));
    render(<ResourcePickerButton purpose="reference-image" onSelect={vi.fn()} />); open();
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    await screen.findByLabelText('选择：乙'); expect(screen.getByLabelText('选择：甲')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('搜索资源'), { target: { value: '杯子' } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ category: 'image', q: '杯子' }, null, expect.any(AbortSignal)));
    fireEvent.change(screen.getByLabelText('资源来源'), { target: { value: 'upload' } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ category: 'image', q: '杯子', source: 'upload' }, null, expect.any(AbortSignal)));
  });
  it('does not let Escape dismiss the parent dialog', async () => {
    const parent = vi.fn(); render(<div onKeyDown={parent}><ResourcePickerButton purpose="reference-image" onSelect={vi.fn()} /></div>); open();
    await screen.findByLabelText('选择：甲'); fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(parent).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('blocks wrong types, missing workspace files, sizes and unsupported formats', () => {
    expect(resourceReuseBlocker(item('x', { category: 'video' }), 'reference-image')).toBe('类型不符');
    expect(resourceReuseBlocker(item('x', { assetId: null }), 'reference-image')).toContain('先入库');
    expect(resourceReuseBlocker(item('x', { byteSize: 9 * 1024 * 1024 }), 'reference-image')).toBe('超过 8MB');
    expect(resourceReuseBlocker(item('x', { width: 4097 }), 'reference-image')).toBe('尺寸超过 4096');
    expect(resourceReuseBlocker(item('x', { mimeType: 'image/gif' }), 'reference-image')).toBe('格式不支持');
    expect(resourceReuseBlocker(item('x', { category: 'video', mimeType: 'video/mp4', durationSeconds: 601 }), 'reference-video')).toBe('超过 10 分钟');
  });
  it('shows an explicit image-preview failure without accepting corrupt bytes', async () => {
    render(<ResourcePickerButton purpose="reference-image" onSelect={vi.fn()} />); open();
    fireEvent.click(await screen.findByRole('button', { name: '预览：甲' }));
    fireEvent.error(screen.getByAltText('甲'));
    expect(screen.getByRole('img', { name: '甲：图片无法预览' })).toBeVisible();
    expect(resolve).not.toHaveBeenCalled();
  });
});
