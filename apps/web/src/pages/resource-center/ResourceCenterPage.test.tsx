import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RoleProvider } from '../../features/auth/useRole';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import { PlatformStateProvider, usePlatformState } from '../../app/usePlatformState';
import { useGlobalStore } from '../../app/providers/global-store';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { resourceCenterApi, type ResourceItem } from '../../services/resource-center-api';
import { ResourceCenterPage } from './ResourceCenterPage';
vi.mock('../../services/resource-center-api', async original => ({ ...await original<typeof import('../../services/resource-center-api')>(), resourceCenterApi: { manage:vi.fn(), rename:vi.fn(), generation:vi.fn(), snapshots:vi.fn(), list: vi.fn(), summary: vi.fn(), detail: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(), download: vi.fn() } }));
const image: ResourceItem = { id: 'r1', title: '商品参考图', category: 'image', assetId: 'a1', materialId: null, generationTaskId: null, variantIndex: null, subtype: null, productId: null, coverUrl: '/api/v1/assets/a1/content', savedAt: '2026-11-19T01:00:00Z', createdAt: '2026-11-19T01:00:00Z', sources: [{ type: 'upload', id: 'a1', slot: 'default', createdAt: '2026-11-19' }], favorite: false, liked: false, width: 800, height: 1200, durationSeconds: null, mimeType: 'image/png', byteSize: 100, status: 'ready', permittedActions: { preview: true, download: true, openWorkspace: false } };
const video: ResourceItem = { ...image, id: 'r2', title: '演示视频', category: 'video', mimeType: 'video/mp4' };
const page = (items: ResourceItem[], cursor: string | null = null) => ({ items, total: 2, pageInfo: { hasMore: Boolean(cursor), nextCursor: cursor } });
function Toast() { const store = usePlatformState(); return <output data-testid="toast">{store.toast}</output>; }
function setup(role:'brand_operator'|'reviewer'='brand_operator') {
  const client = { products: { list: vi.fn().mockResolvedValue([]) }, categories: { list: vi.fn().mockResolvedValue([{ id: 'c1', name: '美妆' }]) }, creators: { list: vi.fn().mockResolvedValue([]) }, channels: { list: vi.fn() }, orders: { list: vi.fn() }, budgets: { list: vi.fn() }, assets: { list: vi.fn() } } as unknown as PlatformDataClient;
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { client, ...render(<MemoryRouter><RoleProvider initialRole={role as 'brand_operator'}><QueryClientProvider client={cache}><PlatformStateProvider><PlatformDataProvider client={client}><ResourceCenterPage/><Toast/></PlatformDataProvider></PlatformStateProvider></QueryClientProvider></RoleProvider></MemoryRouter>) };
}
beforeEach(() => {
  vi.resetAllMocks(); useGlobalStore.setState({ currentWorkspace: { id: 'ws1', name: '空间1' }, workspaceDataRefreshing: false });
  vi.mocked(resourceCenterApi.summary).mockResolvedValue({ categories: { image: 2, video: 1, 'ai-video': 0 }, total: 3 });
  vi.mocked(resourceCenterApi.list).mockResolvedValue(page([image]));
  vi.mocked(resourceCenterApi.detail).mockResolvedValue(image);
});
afterEach(() => { vi.restoreAllMocks(); });
describe('resource gallery', () => {
  it('does not request a known unavailable video cover or repeatedly report it as a new failure',async()=>{
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([{...video,status:'unavailable',coverUrl:'/api/v1/resource-center/items/r2/cover',permittedActions:{preview:false,download:false,openWorkspace:false}}]));
    setup();await screen.findByRole('heading',{name:video.title});
    expect(screen.queryByRole('img',{name:video.title})).not.toBeInTheDocument();
    expect(screen.getByText('资源不可用',{exact:true})).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button',{name:'刷新资源'}));
    await waitFor(()=>expect(resourceCenterApi.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('img',{name:video.title})).not.toBeInTheDocument();
  });
  it('reports failed video covers and retries the same URL on refresh',async()=>{
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([{...video,coverUrl:'/api/v1/resource-center/items/r2/cover'}]));
    const view=setup();
    const cover=await screen.findByRole('img',{name:video.title});
    fireEvent.error(cover);
    expect(screen.getByText('封面暂不可用',{exact:true})).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('封面暂不可用');
    fireEvent.click(screen.getByRole('button',{name:'刷新资源'}));
    expect(await screen.findByRole('img',{name:video.title})).toHaveAttribute('src',expect.stringContaining('/r2/cover'));
    view.unmount();
  });
  it('removes card descriptions and renames inline by double-click with refreshed titles',async()=>{
    vi.mocked(resourceCenterApi.rename).mockResolvedValue({id:'r1',title:'我的商品主图'});
    setup();const heading=await screen.findByRole('heading',{name:image.title});
    const card=heading.closest('article')!;
    expect(card.querySelector('.rc-provenance,.rc-spec')).toBeNull();
    expect(within(card).queryByText('自行上传')).not.toBeInTheDocument();
    fireEvent.click(heading);expect(screen.queryByRole('textbox',{name:'资源名称'})).not.toBeInTheDocument();
    fireEvent.doubleClick(heading);const input=screen.getByRole('textbox',{name:'资源名称'});
    expect(input).toHaveValue(image.title);expect(input).toHaveFocus();
    expect((input as HTMLInputElement).selectionEnd).toBe(image.title.length);
    fireEvent.change(input,{target:{value:' 我的商品主图 '}});
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([{...image,title:'我的商品主图'}]));
    fireEvent.submit(screen.getByRole('form',{name:'重命名资源'}));
    await waitFor(()=>expect(resourceCenterApi.rename).toHaveBeenCalledWith('r1','我的商品主图',expect.any(AbortSignal)));
    await screen.findByRole('heading',{name:'我的商品主图'});
    expect(screen.getByRole('button',{name:'查看 我的商品主图'})).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('资源名称已更新');
  });
  it('starts with the pencil, cancels with Escape or cancel, and never saves an unchanged title',async()=>{
    setup();const pencil=await screen.findByRole('button',{name:'重命名 '+image.title});
    fireEvent.click(pencil);fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:'未保存的草稿'}});
    fireEvent.keyDown(screen.getByLabelText('资源名称'),{key:'Escape'});
    expect(screen.queryByLabelText('资源名称')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'重命名 '+image.title})).toHaveFocus();
    fireEvent.click(screen.getByRole('button',{name:'重命名 '+image.title}));
    expect(screen.getByLabelText('资源名称')).toHaveValue(image.title);
    fireEvent.click(screen.getByRole('button',{name:'取消重命名'}));
    fireEvent.click(screen.getByRole('button',{name:'重命名 '+image.title}));
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    expect(screen.queryByLabelText('资源名称')).not.toBeInTheDocument();
    expect(resourceCenterApi.rename).not.toHaveBeenCalled();
  });
  it('retains drafts and reports rename failures, then allows retry',async()=>{
    vi.mocked(resourceCenterApi.rename).mockRejectedValueOnce(new Error('名称保存失败')).mockResolvedValueOnce({id:'r1',title:'新的参考图'});
    setup();fireEvent.click(await screen.findByRole('button',{name:'重命名 '+image.title}));
    fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:'新的参考图'}});
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('名称保存失败');
    expect(screen.getByTestId('toast')).toHaveTextContent('名称保存失败');
    expect(screen.getByLabelText('资源名称')).toHaveValue('新的参考图');
    expect(screen.getByRole('button',{name:'保存名称'})).toBeEnabled();
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([{...image,title:'新的参考图'}]));
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    await screen.findByRole('heading',{name:'新的参考图'});
    expect(resourceCenterApi.rename).toHaveBeenCalledTimes(2);
  });
  it('rejects whitespace and prevents duplicate submissions while saving',async()=>{
    let finish!:(value:{id:string;title:string})=>void;
    vi.mocked(resourceCenterApi.rename).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    setup();fireEvent.click(await screen.findByRole('button',{name:'重命名 '+image.title}));
    fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:'   '}});
    expect(screen.getByRole('button',{name:'保存名称'})).toBeDisabled();
    fireEvent.submit(screen.getByRole('form',{name:'重命名资源'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('资源名称不能为空');
    expect(resourceCenterApi.rename).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:'有效的名称'}});
    fireEvent.submit(screen.getByRole('form',{name:'重命名资源'}));
    fireEvent.submit(screen.getByRole('form',{name:'重命名资源'}));
    expect(resourceCenterApi.rename).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('资源名称')).toBeDisabled();
    expect(screen.getByRole('button',{name:'取消重命名'})).toBeDisabled();
    await act(async()=>finish({id:'r1',title:'有效的名称'}));
  });
  it('aborts pending rename on workspace switch and discards stale feedback',async()=>{
    let finish!:(value:{id:string;title:string})=>void;
    vi.mocked(resourceCenterApi.rename).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    setup();fireEvent.click(await screen.findByRole('button',{name:'重命名 '+image.title}));
    fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:'旧空间名称'}});
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    const signal=vi.mocked(resourceCenterApi.rename).mock.calls[0][2]!;
    act(()=>useGlobalStore.getState().setCurrentWorkspace({id:'ws2',name:'空间2'}));
    expect(signal.aborted).toBe(true);
    await act(async()=>finish({id:'r1',title:'旧空间名称'}));
    expect(screen.getByTestId('toast')).toBeEmptyDOMElement();
    expect(screen.queryByLabelText('资源名称')).not.toBeInTheDocument();
  });
  it('confirms hide, reports partial failures and restores without deleting files',async()=>{
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([image,video]));
    vi.mocked(resourceCenterApi.manage).mockResolvedValueOnce({succeeded:['r1'],failed:[{id:'r2',code:'RESOURCE_NOT_FOUND'}]}).mockResolvedValueOnce({succeeded:['r2'],failed:[]});
    setup();await screen.findByText('商品参考图');fireEvent.click(screen.getByLabelText('选择当前已加载资源'));
    fireEvent.click(screen.getByRole('button',{name:'移出所选'}));expect(resourceCenterApi.manage).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('原文件、喜欢和收藏均保留');
    fireEvent.click(screen.getByRole('button',{name:'确认移出'}));
    await waitFor(()=>expect(resourceCenterApi.manage).toHaveBeenCalledWith(['r1','r2'],'hide',expect.any(AbortSignal)));
    expect(await screen.findByRole('alert')).toHaveTextContent('1 项无权访问或来源已失效，未修改');expect(screen.getByTestId('toast')).toHaveTextContent('未修改');
    fireEvent.change(screen.getByLabelText('资源范围'),{target:{value:'hidden'}});
    await waitFor(()=>expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({visibility:'hidden'}),null,expect.any(AbortSignal)));
    fireEvent.click(await screen.findByLabelText('选择 演示视频'));fireEvent.click(screen.getByRole('button',{name:'恢复所选'}));
    await waitFor(()=>expect(resourceCenterApi.manage).toHaveBeenLastCalledWith(['r2'],'restore',expect.any(AbortSignal)));
    await waitFor(()=>expect(screen.getByLabelText('选择 演示视频')).not.toBeChecked());
  });
  it('renames only after confirmation and requests hidden details explicitly',async()=>{
    vi.mocked(resourceCenterApi.rename).mockResolvedValue({id:'r1',title:'我的参考图'});setup();
    fireEvent.change(screen.getByLabelText('资源范围'),{target:{value:'hidden'}});
    fireEvent.click(await screen.findByRole('button',{name:'查看 商品参考图'}));await screen.findByRole('button',{name:'重命名'});
    expect(resourceCenterApi.detail).toHaveBeenCalledWith('r1',expect.any(AbortSignal),'hidden');
    fireEvent.click(screen.getByRole('button',{name:'重命名'}));fireEvent.change(screen.getByLabelText('资源名称'),{target:{value:' 我的参考图 '}});
    expect(resourceCenterApi.rename).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    await waitFor(()=>expect(resourceCenterApi.rename).toHaveBeenCalledWith('r1','我的参考图',expect.any(AbortSignal)));
    await waitFor(()=>expect(screen.getByTestId('toast')).toHaveTextContent('资源名称已更新'));
  });
  it('does not offer management or rename to a read-only reviewer',async()=>{
    setup('reviewer');fireEvent.doubleClick(await screen.findByRole('heading',{name:image.title}));
    expect(screen.queryByLabelText('资源名称')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'重命名 '+image.title})).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button',{name:'查看 商品参考图'}));await screen.findByRole('dialog');
    expect(screen.queryByLabelText('选择当前已加载资源')).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:'重命名'})).not.toBeInTheDocument();
  });
  it('caps select-all at 100 resources without disabling deselection',async()=>{
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page(Array.from({length:110},(_,index)=>({...image,id:'r'+index,title:'参考图'+index}))));setup();
    await screen.findByText('参考图0');fireEvent.click(screen.getByLabelText('选择当前已加载资源'));
    expect(screen.getByText('已选 100 项')).toBeInTheDocument();expect(screen.getByLabelText('选择 参考图100')).toBeDisabled();expect(screen.getByLabelText('选择 参考图0')).not.toBeDisabled();
    fireEvent.click(screen.getByLabelText('选择 参考图0'));expect(screen.getByLabelText('选择 参考图100')).not.toBeDisabled();
  });
  it('loads only personal snapshot options on demand and filters by the chosen snapshot',async()=>{
    vi.mocked(resourceCenterApi.snapshots).mockResolvedValue({items:[{id:'s1',workspaceId:'ws1',name:'测试快照',productIds:[],filters:{},sourcePeriod:null,createdBy:'u1',createdAt:'2026-11-19'}],total:1});
    setup();await screen.findByText('商品参考图');expect(resourceCenterApi.snapshots).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('来源筛选'),{target:{value:'snapshot'}});await screen.findByRole('option',{name:'测试快照'});
    fireEvent.change(screen.getByLabelText('快照筛选'),{target:{value:'s1'}});
    await waitFor(()=>expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({source:'snapshot',snapshotId:'s1'}),null,expect.any(AbortSignal)));
    fireEvent.change(screen.getByLabelText('来源筛选'),{target:{value:'upload'}});
    await waitFor(()=>expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({source:'upload',snapshotId:undefined}),null,expect.any(AbortSignal)));
  });
  it('supports arrow and Home/End category navigation with one tab stop', async () => {
    setup();
    await screen.findByRole('button', { name: '查看 商品参考图' });
    const imageTab = screen.getByRole('tab', { name: '图片 2' });
    imageTab.focus(); fireEvent.keyDown(imageTab, { key: 'ArrowLeft' });
    const aiTab = screen.getByRole('tab', { name: 'AI视频 0' });
    expect(aiTab).toHaveFocus(); expect(aiTab).toHaveAttribute('aria-selected', 'true');
    expect(imageTab).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(aiTab, { key: 'Home' }); expect(imageTab).toHaveFocus();
    fireEvent.keyDown(imageTab, { key: 'End' }); expect(aiTab).toHaveFocus();
  });
  it('defaults to images and preserves basic data without loading advertising or all assets', async () => {
    const { client } = setup();
    await screen.findByRole('button', { name: '查看 商品参考图' });
    expect(screen.getByRole('tab', { name: '图片 2' })).toHaveAttribute('aria-selected', 'true');
    expect(client.assets.list).not.toHaveBeenCalled();
    expect(client.categories.list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '基础资料' }));
    expect(await screen.findByText('美妆')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '达人' }));
    expect(await screen.findByText('当前工作空间暂无达人数据。')).toBeInTheDocument();
    for (const name of ['渠道', '订单', '预算']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(client.channels.list).not.toHaveBeenCalled();
    expect(client.orders.list).not.toHaveBeenCalled();
    expect(client.budgets.list).not.toHaveBeenCalled();
  });
  it('pages on the server, deduplicates and resets cursor on category/filter changes', async () => {
    vi.mocked(resourceCenterApi.list).mockImplementation(async (filters, cursor) => filters.category === 'video' ? page([video]) : cursor ? page([image, { ...image, id: 'r3', title: '第二张图' }]) : page([image], 'next'));
    setup();
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    await screen.findByRole('button', { name: '查看 第二张图' });
    expect(screen.getAllByRole('button', { name: '查看 商品参考图' })).toHaveLength(1);
    expect(resourceCenterApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: 'image' }), 'next', expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('tab', { name: /视频素材/ }));
    await screen.findByRole('button', { name: '查看 演示视频' });
    expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'video' }), null, expect.any(AbortSignal));
    fireEvent.change(screen.getByLabelText('来源筛选'), { target: { value: 'favorite' } });
    await waitFor(() => expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'favorite' }), null, expect.any(AbortSignal)));
  });
  it('searches only on submit and reports filtered empty results', async () => {
    setup(); await screen.findByText('商品参考图');
    const count = vi.mocked(resourceCenterApi.list).mock.calls.length;
    fireEvent.change(screen.getByLabelText('搜索资源'), { target: { value: '不存在' } });
    expect(resourceCenterApi.list).toHaveBeenCalledTimes(count);
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([]));
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    expect(await screen.findByText('暂无图片')).toBeInTheDocument();
    expect(resourceCenterApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ q: '不存在' }), null, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await waitFor(() => expect(screen.getByLabelText('搜索资源')).toHaveValue(''));
  });
  it('shows failures with retry and never shows a false empty state', async () => {
    vi.mocked(resourceCenterApi.list).mockRejectedValue(new Error('offline')); setup();
    await screen.findByText('资源加载失败，请稍后重试。');
    expect(screen.queryByText('暂无图片')).not.toBeInTheDocument();
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([image]));
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('商品参考图');
  });
  it('does not mount video media until a detail is explicitly opened, closes with Escape', async () => {
    vi.mocked(resourceCenterApi.list).mockResolvedValue(page([video])); vi.mocked(resourceCenterApi.detail).mockResolvedValue(video);
    setup(); const trigger = await screen.findByRole('button', { name: '查看 演示视频' }); trigger.focus();
    expect(document.querySelectorAll('video')).toHaveLength(0); expect(resourceCenterApi.detail).not.toHaveBeenCalled();
    fireEvent.click(trigger); await waitFor(() => expect(document.querySelectorAll('video')).toHaveLength(1));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(document.querySelectorAll('video')).toHaveLength(0); expect(trigger).toHaveFocus();
  });
  it('does not preview or download revoked resources', async () => {
    vi.mocked(resourceCenterApi.detail).mockRejectedValue(new Error('404')); setup();
    fireEvent.click(await screen.findByRole('button', { name: '查看 商品参考图' }));
    await screen.findByText('资源不存在、已移除或暂时无法读取。');
    expect(within(screen.getByRole('dialog')).queryByRole('img')).not.toBeInTheDocument();
  });
  it('rechecks permission before downloading', async () => {
    setup(); fireEvent.click(await screen.findByRole('button', { name: '下载 商品参考图' }));
    await waitFor(() => expect(resourceCenterApi.download).toHaveBeenCalledWith(image, expect.any(AbortSignal)));
    expect(resourceCenterApi.detail).toHaveBeenCalledWith('r1', expect.any(AbortSignal), 'visible');
  });
  it('uploads a video without requiring a product and notifies only after success', async () => {
    vi.mocked(resourceCenterApi.uploadVideo).mockResolvedValue({ resourceCenter: { saved: true, itemId: 'r2' } });
    setup(); fireEvent.click(screen.getByRole('button', { name: '上传视频' }));
    const file = new File(['video'], 'my-video.mp4', { type: 'video/mp4' });
    fireEvent.change(screen.getByLabelText('视频文件'), { target: { files: [file] } });
    expect(screen.getByLabelText('资源名称')).toHaveValue('my-video');
    expect(screen.getByTestId('toast')).toHaveTextContent('');
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(resourceCenterApi.uploadVideo).toHaveBeenCalledWith(file, 'my-video', undefined, expect.any(AbortSignal),expect.objectContaining({file,title:'my-video'})));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('toast')).toHaveTextContent('已保存到资源中心');
  });
  it('keeps upload errors in the dialog without a success toast', async () => {
    vi.mocked(resourceCenterApi.uploadImage).mockRejectedValue(new Error('存储不可用')); setup();
    fireEvent.click(screen.getByRole('button', { name: '上传图片' }));
    fireEvent.change(screen.getByLabelText('图片文件'), { target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await within(screen.getByRole('dialog')).findByText('存储不可用',{exact:false}); expect(screen.getByRole('dialog')).toBeInTheDocument(); expect(screen.getByTestId('toast')).toHaveTextContent('存储不可用');
  });
  it('discards pending upload feedback on workspace switch', async () => {
    let resolve!: (result: { resourceCenter: { saved: boolean; itemId: string } }) => void;
    vi.mocked(resourceCenterApi.uploadImage).mockImplementation(() => new Promise(done => { resolve = done; })); setup();
    fireEvent.click(screen.getByRole('button', { name: '上传图片' }));
    fireEvent.change(screen.getByLabelText('图片文件'), { target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    const signal = vi.mocked(resourceCenterApi.uploadImage).mock.calls[0][2]!;
    expect(signal.aborted).toBe(false);
    act(() => useGlobalStore.getState().setCurrentWorkspace({ id: 'ws2', name: '空间2' }));
    expect(signal.aborted).toBe(true);
    await act(async () => resolve({ resourceCenter: { saved: true, itemId: 'r1' } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.getByTestId('toast')).toBeEmptyDOMElement();
  });
});
