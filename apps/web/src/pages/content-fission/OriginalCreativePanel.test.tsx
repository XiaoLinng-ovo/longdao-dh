import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginalCreativePanel } from './OriginalCreativePanel';
import * as resourceApi from '../../services/asset-resource-api';
import { originalVideoTargetDurations } from '../../services/fission-pipeline-api';
import { PlatformStateProvider, usePlatformState } from '../../app/usePlatformState';
import { useGlobalStore } from '../../app/providers/global-store';

const { request, uploadImage } = vi.hoisted(() => ({ request: vi.fn(), uploadImage: vi.fn() }));
const fetchImage = vi.fn<typeof fetch>();
vi.mock('../../services/fission-pipeline-api', async importOriginal => ({ ...await importOriginal<typeof import('../../services/fission-pipeline-api')>(), originalFissionApi: { request, uploadImage } }));
vi.mock('./VideoSegmentPreview', () => ({ VideoSegmentPreview: () => null }));
vi.mock('../../components/ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../../test/resource-picker-double')).ResourcePickerButtonDouble }));
const product = { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['image1'], revision: 'revision1' };
const video = { configId: 'connection1', model: 'video1', size: '720x1280', durationSeconds: 5, connections: [{ id: 'connection1', name: '视频连接', model: 'video1' }], canEdit: true, canEditParameters: true };

function SaveNotification() {
  const { toast } = usePlatformState();
  return toast ? <div className="toast" role="status">{toast}</div> : null;
}
function NotificationWrapper({ children }: PropsWithChildren) {
  return <PlatformStateProvider>{children}<SaveNotification /></PlatformStateProvider>;
}
function setup(videoResponse = video, loadError?: Error, productResponse: typeof product & { hasMainImage?: boolean } = product, operatorMode = false, notifications = false) {
  const onReady = vi.fn(), onProductSaved = vi.fn();
  request.mockImplementation(async (path: string, method: string, body: any) => {
    if (loadError) throw loadError;
    if (path.endsWith('download-url')) return { url: 'https://media.example/product.png' };
    if (path.endsWith('video-config')) return method === 'PUT' ? body : videoResponse;
    return method === 'PUT' ? { ...body, revision: 'revision2', hasMainImage: productResponse.hasMainImage } : productResponse;
  });
  render(<OriginalCreativePanel productId="product1" operatorMode={operatorMode} busy={false} method={null} onReady={onReady} onProductSaved={onProductSaved} />, { wrapper: notifications ? NotificationWrapper : undefined });
  return { onReady, onProductSaved };
}
describe('原创改编资料与生成条件', () => {
  it.each([false,true])('商品保存等待批次修订同步，失败时不重新开放创作；失败=%s',async failed=>{
    let resolve!:()=>void,reject!:(error:Error)=>void;
    const pending=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    request.mockImplementation(async(path:string,method:string,body:unknown)=>path.endsWith('video-config')?video:method==='PUT'?{...product,...body as object,revision:'revision2'}:product);
    const onReady=vi.fn(),onProductSaved=vi.fn(()=>pending);
    render(<OriginalCreativePanel productId="product1" productBriefPath="fission-batches/b/items/i/product-brief" busy={false} method={null} onReady={onReady} onProductSaved={onProductSaved}/>);
    await waitFor(()=>expect(onReady).toHaveBeenLastCalledWith({product:true,video:true}));
    fireEvent.click(screen.getByRole('button',{name:'重新确认商品资料'}));
    await waitFor(()=>expect(onProductSaved).toHaveBeenCalledOnce());
    expect(screen.getByRole('button',{name:'处理中…'})).toBeDisabled();
    expect(onReady).toHaveBeenLastCalledWith({product:false,video:false});
    await act(async()=>{if(failed)reject(new Error('批次状态同步失败'));else resolve();});
    await waitFor(()=>expect(onReady).toHaveBeenLastCalledWith({product:!failed,video:true}));
    if(failed)expect(await screen.findByRole('alertdialog')).toHaveTextContent('批次状态同步失败');
  });
  it.each(['brief','video'].flatMap(operation=>['creation','workspace','unmount'].map(change=>({operation,change}))))('ignores late $operation save results after $change changes',async({operation,change})=>{
    let resolveSave!:(value:any)=>void;
    const pending=new Promise(resolve=>{resolveSave=resolve;});
    const oldPath='fission-batches/old/items/old/product-brief',newPath='fission-batches/new/items/new/product-brief';
    const next={...product,name:'新创作商品',facts:['新创作事实'],appearance:'新创作外观'};
    let switched=false;
    request.mockImplementation(async(path:string,method:string)=>method==='PUT'?pending:path.endsWith('video-config')?video:switched?next:product);
    const onProductSaved=vi.fn(),onReady=vi.fn();
    const panel=(path:string)=><OriginalCreativePanel productId="product1" productBriefPath={path} busy={false} method={null} onReady={onReady} onProductSaved={onProductSaved}/>;
    const view=render(panel(oldPath));
    await waitFor(()=>expect(screen.getByLabelText('商品名称')).toHaveValue(product.name));
    if(operation==='video'){
      fireEvent.change(screen.getByLabelText('成片时长'),{target:{value:'10'}});
      fireEvent.click(screen.getByRole('button',{name:'保存视频生成配置'}));
    }else fireEvent.click(screen.getByRole('button',{name:'重新确认商品资料'}));
    await waitFor(()=>expect(request.mock.calls.some(([,method])=>method==='PUT')).toBe(true));
    switched=true;
    if(change==='unmount')view.unmount();
    else{
      if(change==='creation')view.rerender(panel(newPath));
      else act(()=>useGlobalStore.setState({currentWorkspace:{id:'next-workspace',name:'下一工作空间'}}));
      await waitFor(()=>expect(screen.getByLabelText('商品名称')).toHaveValue(next.name));
    }
    await act(async()=>resolveSave(operation==='video'?{...video,durationSeconds:10}:{...product,name:'迟到的旧商品',revision:'old-response'}));
    if(change!=='unmount'){
      expect(screen.getByLabelText('商品名称')).toHaveValue(next.name);
      expect(screen.getByLabelText('已确认的商品事实')).toHaveValue('新创作事实');
      expect(screen.getByLabelText('成片时长')).toHaveValue('5');
    }
    expect(onProductSaved).not.toHaveBeenCalled();
    expect(screen.queryByText('视频时长已保存，请重新生成分镜。')).not.toBeInTheDocument();
    view.unmount();useGlobalStore.setState({currentWorkspace:null});
  });
  it('loads and saves the creation-owned brief with an optimistic revision, never the catalog endpoint',async()=>{
    const path='fission-batches/batch-a/items/item-a/product-brief',onProductSaved=vi.fn();
    request.mockImplementation(async(current:string,method:string,body:any)=>current.endsWith('video-config')?video:method==='PUT'?{...body,revision:'revision2'}:product);
    render(<OriginalCreativePanel productId="product1" productBriefPath={path} busy={false} method={null} onReady={()=>undefined} onProductSaved={onProductSaved}/>);
    await waitFor(()=>expect(screen.getByLabelText('商品名称')).toHaveValue(product.name));
    fireEvent.change(screen.getByLabelText('商品名称'),{target:{value:'本次独立资料'}});
    fireEvent.click(screen.getByRole('button',{name:'确认并保存商品资料'}));
    await waitFor(()=>expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith(path,'PUT',expect.objectContaining({name:'本次独立资料',expectedRevision:'revision1'}));
    expect(request.mock.calls.some(([url])=>url==='fission-pipeline/products/product1')).toBe(false);
  });
  it('keeps a reused image in the draft until explicit product save without uploading', async () => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByRole('button', { name: 'pick-reference-image' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: false, video: true }));
    expect(screen.queryByText('资源中心图片已加入当前资料，待保存')).not.toBeInTheDocument();
    expect(screen.queryByText('商品资料有未保存修改')).not.toBeInTheDocument();
    expect(uploadImage).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([, method]) => method === 'PUT')).toBe(false);
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认并保存商品资料' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('fission-pipeline/products/product1', 'PUT', expect.objectContaining({ imageAssetIds: ['image1', 'asset-picked'] }));
  });
  beforeEach(() => {
    vi.resetAllMocks();
    fetchImage.mockImplementation(async () => new Response('image bytes', { headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchImage);
    vi.stubGlobal('Image', class { async decode() {} });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:reference-image';
      static revokeObjectURL = () => {};
    });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('shows product save success only in a 3500ms toast and restarts it on repeated saves', async () => {
    const { onReady, onProductSaved } = setup(video, undefined, product, false, true);
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新确认商品资料' })); });
    expect(onProductSaved).toHaveBeenCalledOnce();
    expect(screen.getByText('商品资料已保存')).toHaveClass('toast');
    expect(document.querySelector('.fission-original-product')).not.toHaveTextContent('商品资料已保存');
    act(() => vi.advanceTimersByTime(3000));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新确认商品资料' })); });
    expect(onProductSaved).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(3499));
    expect(screen.getByText('商品资料已保存')).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('商品资料已保存')).not.toBeInTheDocument();
  });
  it('keeps save errors visible without a success toast', async () => {
    const { onReady, onProductSaved } = setup(video, undefined, product, false, true);
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    request.mockRejectedValueOnce(new Error('商品资料保存失败，请重试'));
    fireEvent.click(screen.getByRole('button', { name: '重新确认商品资料' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('商品资料保存失败，请重试');
    expect(screen.queryByText('商品资料已保存')).not.toBeInTheDocument();
    expect(onProductSaved).not.toHaveBeenCalled();
  });
  it('allows ordinary users to save duration and frame without model access', async () => {
    setup({ ...video, canEdit: false, canEditParameters: true });
    fireEvent.click(await screen.findByText(/视频参数/));
    expect(screen.queryByLabelText('视频模型')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频生成连接')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('画幅'), { target: { value: '1280x720' } });
    fireEvent.change(screen.getByLabelText('成片时长'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { size: '1280x720', durationSeconds: 10, transitionMode: 'cut' }));
    expect(await screen.findByText('视频时长已保存，请重新生成分镜。')).toBeVisible();
  });
  it('显式选择尾帧接续并保存，保留普通切镜选项，不改变现有分镜',async()=>{
    const {onReady,onProductSaved}=setup({...video,canEdit:false});
    fireEvent.click(await screen.findByText(/视频参数/));
    expect(screen.getByLabelText('镜头衔接')).toHaveValue('cut');
    fireEvent.change(screen.getByLabelText('镜头衔接'),{target:{value:'tail-reference'}});
    await waitFor(()=>expect(onReady).toHaveBeenLastCalledWith({product:true,video:false}));
    fireEvent.click(screen.getByRole('button',{name:'保存视频生成配置'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith('fission-pipeline/video-config','PUT',expect.objectContaining({transitionMode:'tail-reference'})));
    await waitFor(()=>expect(onReady).toHaveBeenLastCalledWith({product:true,video:true}));
    expect(onProductSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('option',{name:'普通切镜'})).toBeInTheDocument();
  });
  it('运营模式下视频配置不可用不阻止确认商品和脚本创作',async()=>{
    const ready=vi.fn();
    request.mockImplementation(async(path:string)=>{if(path.endsWith('video-config'))throw new Error('视频配置不可用');return product;});
    render(<OriginalCreativePanel productId="product1" operatorMode busy={false} method={null} onReady={ready} onProductSaved={vi.fn()}/>);
    await waitFor(()=>expect(ready).toHaveBeenLastCalledWith({product:true,video:false}));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText(/视频配置暂不可用/)).toBeInTheDocument();
  });
  it('平台视频配置缺失时不误报可生成视频',async()=>{
    const {onReady}=setup({...video,canEdit: false, canEditParameters: false,configId:'',model:'',connections:[]});
    await waitFor(()=>expect(onReady).toHaveBeenLastCalledWith({product:true,video:false}));
    expect(screen.getByText(/平台视频配置尚未就绪/)).toBeInTheDocument();
  });
  it('运营模式编辑视频连接只阻止视频制作，不锁定脚本操作',async()=>{
    const ready=vi.fn(),dirty=vi.fn();
    request.mockImplementation(async(path:string)=>path.endsWith('video-config')?video:product);
    render(<OriginalCreativePanel productId="product1" operatorMode busy={false} method={null} onReady={ready} onProductSaved={vi.fn()} onDirtyChange={dirty}/>);
    await waitFor(()=>expect(ready).toHaveBeenLastCalledWith({product:true,video:true}));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频模型'),{target:{value:'another-video-model'}});
    await waitFor(()=>expect(ready).toHaveBeenLastCalledWith({product:true,video:false}));
    expect(dirty).toHaveBeenLastCalledWith(false);
  });
  it('商品图通过平台鉴权接口预览，不向浏览器暴露私有存储地址', async () => {
    setup();
    const image = await screen.findByAltText('真实商品图片 1');
    expect(image).toHaveAttribute('src', 'blob:reference-image');
    expect(fetchImage).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/assets\/image1\/content$/), expect.objectContaining({ credentials: 'include' }));
    expect(request.mock.calls.some(([path]) => path.endsWith('/download-url'))).toBe(false);
  });
  it('商品图选填，保存空上传列表后仍使用商品主图', async () => {
    const { onReady, onProductSaved } = setup(video, undefined, { ...product, imageAssetIds: [], revision: '', hasMainImage: true }, true);
    const preview = await screen.findByAltText('商品主图');
    expect(preview).toHaveAttribute('src', 'blob:reference-image');
    expect(fetchImage).toHaveBeenCalledWith(expect.stringContaining('/fission-pipeline/products/product1/main-image'), expect.objectContaining({ credentials: 'include' }));
    expect(screen.getByLabelText('真实商品图片（选填）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认并保存商品资料' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('fission-pipeline/products/product1', 'PUT', {
      name: product.name, appearance: product.appearance, facts: product.facts, prohibitedClaims: '', imageAssetIds: [],
    });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
  });
  it('上传图优先，移除最后一张时恢复主图预览', async () => {
    setup(video, undefined, { ...product, imageAssetIds: [], hasMainImage: true });
    await screen.findByAltText('商品主图');
    uploadImage.mockResolvedValueOnce('new-image');
    fireEvent.change(screen.getByLabelText('真实商品图片（选填）'), { target: { files: [new File(['image'], 'product.png', { type: 'image/png' })] } });
    await screen.findByAltText('真实商品图片 1');
    expect(screen.queryByAltText('商品主图')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '移除第 1 张' }));
    expect(await screen.findByAltText('商品主图')).toBeInTheDocument();
    expect(screen.queryByAltText('真实商品图片 1')).not.toBeInTheDocument();
  });
  it('主图读取失败时可重试，也可上传替代图片', async () => {
    fetchImage.mockResolvedValueOnce(new Response(null, { status: 404 }));
    setup(video, undefined, { ...product, imageAssetIds: [], hasMainImage: true });
    expect(await screen.findByText('商品主图无法预览，可上传参考图')).toBeInTheDocument();
    expect(screen.getByLabelText('真实商品图片（选填）')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '重新加载：商品主图' }));
    expect(await screen.findByAltText('商品主图')).toBeInTheDocument();
  });
  it('商品没有主图或上传图时提示补传，不阻止保存文字资料', async () => {
    const { onReady } = setup(video, undefined, { ...product, imageAssetIds: [], hasMainImage: false }, true);
    expect(await screen.findByText('暂无商品主图；生成前请上传参考图')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认并保存商品资料' })).toBeEnabled();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: false, video: true }));
  });
  it('保存商品图片到资源中心并防止重复提交', async () => {
    const save = vi.spyOn(resourceApi, 'saveAssetToResourceCenter').mockResolvedValue();
    setup();
    const button = await screen.findByRole('button', { name: '保存到资源中心' });
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledWith('image1', '白色水杯参考图',expect.any(AbortSignal)));
    expect(screen.getByRole('button', { name: '已保存到资源中心' })).toBeDisabled();
  });
  it('未确认的商品修改阻止后续生成，保存新版本后使旧分镜失效', async () => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.change(screen.getByLabelText('商品外观约束'), { target: { value: '新包装，白色杯身' } });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: false, video: true }));
    fireEvent.change(screen.getByLabelText(/已确认的商品事实/), { target: { value: '容量 500ml\n 杯身为不锈钢 ' } });
    fireEvent.click(screen.getByRole('button', { name: '确认并保存商品资料' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('fission-pipeline/products/product1', 'PUT', expect.objectContaining({ facts: ['容量 500ml', '杯身为不锈钢'], appearance: '新包装，白色杯身' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
  });
  it('视频配置编辑后停止生成，保存后保留连接选项', async () => {
    const { onReady } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: 'video2' } });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection1', model: 'video2', size: '720x1280', durationSeconds: 5, transitionMode: 'cut' });
    expect(screen.getByRole('option', { name: '视频连接' })).toBeInTheDocument();
  });
  it('普通用户不展示视频连接、模型 ID 和技术说明', async () => {
    const { onReady } = setup({ ...video, canEdit: false, canEditParameters: false });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.queryByText('视频生成配置已由平台统一管理，可直接生成内容。')).not.toBeInTheDocument();
    expect(screen.queryByText('参考图：已上传商品图片')).not.toBeInTheDocument();
    expect(screen.getByLabelText('真实商品图片（选填）')).toBeEnabled();
    expect(screen.getByText('参考图不能包含真人，请先去除真人后再使用。')).toBeVisible();
    expect(screen.queryByText(/视频参数/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频生成连接')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频模型')).not.toBeInTheDocument();
    expect(screen.queryByText(/填写视频接口支持的模型 ID/)).not.toBeInTheDocument();
  });
  it.each(['', '   '])('视频模型为空或仅空格时阻止保存并明确提示填写模型 ID (%j)', async model => {
    const { onReady } = setup({ ...video, model, connections: [{ ...video.connections[0], model: '' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('请填写视频模型 ID');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
  });
  it('选择连接后自动匹配该连接配置的模型，保存前阻止生成', async () => {
    const { onReady } = setup({ ...video, configId: '', model: '' });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection1' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('video1');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
    expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ configId: 'connection1', model: 'video1' }));
  });
  it.each(['', '   '])('加载已选连接时自动补全空白模型 (%j)，仍需保存', async model => {
    const { onReady } = setup({ ...video, model });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/视频参数/));
    expect(screen.getByLabelText('视频模型')).toHaveValue('video1');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
  });
  it('切换连接替换旧模型且保留画幅和时长，仍允许手动覆盖', async () => {
    const { onReady } = setup({ ...video, model: 'custom-video', durationSeconds: 12, connections: [...video.connections, { id: 'connection2', name: '第二个连接', model: '  minimax-h3  ' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    expect(screen.getByLabelText('视频模型')).toHaveValue('custom-video');
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection2' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('minimax-h3');
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: 'custom-second-video' } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection2', model: 'custom-second-video', size: '720x1280', durationSeconds: 12, transitionMode: 'cut' });
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection1' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('video1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('平台分配的视频模型对普通用户直接就绪且不展示模型详情', async () => {
    const { onReady } = setup({ ...video, configId: 'platform:video_generation', model: 'platform-video', canEdit: false, canEditParameters: false,
      connections: [{ id: 'platform:video_generation', name: '平台统一分配的视频模型', model: 'platform-video' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.queryByText('视频生成配置已由平台统一管理，可直接生成内容。')).not.toBeInTheDocument();
    expect(screen.queryByText(/视频参数/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频模型')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频生成连接')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('成片时长')).not.toBeInTheDocument();
  });
  it('加载时保留手动保存的模型，不因连接默认模型不同而覆盖', async () => {
    const { onReady } = setup({ ...video, model: 'custom-video' });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection1' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('custom-video');
    expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true });
  });
  it.each(['', 'connection2'])('清空连接或切换到无模型连接不会残留上一个模型 (%j)', async configId => {
    const { onReady } = setup({ ...video, connections: [...video.connections, { id: 'connection2', name: '空模型连接', model: '' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: configId } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('');
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(configId ? '请填写视频模型 ID' : '请选择视频生成连接');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
  });
  it('没有选择连接时阻止保存并明确提示', async () => {
    const { onReady } = setup({ ...video, configId: '' });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('请选择视频生成连接');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
  });
  it('保存时去掉模型 ID 两端空格', async () => {
    const { onReady } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: '  video2  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection1', model: 'video2', size: '720x1280', durationSeconds: 5, transitionMode: 'cut' }));
    await waitFor(() => expect(screen.getByLabelText('视频模型')).toHaveValue('video2'));
  });
  it('保存新时长后使旧分镜失效，重复保存相同时长不再清空', async () => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    expect(screen.getByLabelText('成片时长')).toHaveValue('5');
    fireEvent.change(screen.getByLabelText('成片时长'), { target: { value: '12' } });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ durationSeconds: 12 }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.getByRole('status')).toHaveTextContent('请重新生成分镜');
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('视频生成配置已保存'));
    expect(onProductSaved).toHaveBeenCalledOnce();
  });
  it.each(originalVideoTargetDurations)('保留短片选项并正确保存 %s 秒总时长', async seconds => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    const select = screen.getByLabelText('成片时长') as HTMLSelectElement;
    expect(Array.from(select.options, option => Number(option.value))).toEqual(originalVideoTargetDurations);
    fireEvent.change(select, { target: { value: String(seconds) } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ durationSeconds: seconds })));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(onProductSaved).toHaveBeenCalledTimes(seconds === 5 ? 0 : 1);
  });
  it.each([15, 17, 24, 30, 45, 60, 120, 180])('保留已保存的 %s 秒长片配置，不重置为5秒或使分镜失效', async durationSeconds => {
    const { onReady, onProductSaved } = setup({ ...video, durationSeconds });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    expect(screen.getByLabelText('成片时长')).toHaveValue(String(durationSeconds));
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ durationSeconds })));
    expect(onProductSaved).not.toHaveBeenCalled();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.getByRole('status')).toHaveTextContent('视频生成配置已保存');
  });
  it('使用服务器提供的时长选项而非覆盖为本地短片列表', async () => {
    setup({ ...video, allowedDurations: [5, 15, 30] } as typeof video);
    fireEvent.click(await screen.findByText(/视频参数/));
    expect(Array.from((screen.getByLabelText('成片时长') as HTMLSelectElement).options, option => Number(option.value))).toEqual([5,15,30]);
  });
  it.each([4, 5, 6, 7, 8, 9, 10, 11, 12])('加载已保存的 %s 秒成片时长', async seconds => {
    const { onReady } = setup({ ...video, durationSeconds: seconds });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/视频参数/));
    expect(screen.getByLabelText('成片时长')).toHaveValue(String(seconds));
  });
  it('上传失败显示原因，并保留已确认商品图和资料', async () => {
    uploadImage.mockRejectedValueOnce(new Error('图片上传失败，请重试'));
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.change(screen.getByLabelText('真实商品图片（选填）'), { target: { files: [new File(['image'], 'product.png', { type: 'image/png' })] } });
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('图片上传失败，请重试');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '真实商品图片 1' })).toBeInTheDocument();
    expect(onProductSaved).not.toHaveBeenCalled();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
  });
  it('保存失败需要确认关闭，并保留未保存修改以便重试', async () => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.change(screen.getByLabelText('商品名称'), { target: { value: '修改后的商品名称' } });
    fireEvent.change(screen.getByLabelText(/已确认的商品事实/), { target: { value: '容量 500ml\n真实卖点' } });
    request.mockRejectedValueOnce(new Error('请填写商品名称、外观、至少一条真实卖点，并上传 1 至 4 张商品参考图'));
    fireEvent.click(screen.getByRole('button', { name: '确认并保存商品资料' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('至少一条真实卖点');
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('商品名称')).toHaveValue('修改后的商品名称');
    expect(screen.getByLabelText(/已确认的商品事实/)).toHaveValue('容量 500ml\n真实卖点');
    expect(onReady).toHaveBeenLastCalledWith({ product: false, video: true });
    fireEvent.click(screen.getByRole('button', { name: '确认并保存商品资料' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
  });
  it('读取资料失败时阻止生成并显示错误', async () => {
    const { onReady } = setup(video, new Error('读取商品资料失败'));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('读取商品资料失败');
    expect(onReady).toHaveBeenLastCalledWith({ product: false, video: false });
    expect(screen.getByLabelText('商品名称')).toBeDisabled();
  });
});
