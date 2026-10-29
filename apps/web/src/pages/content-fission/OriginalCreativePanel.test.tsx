import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginalCreativePanel } from './OriginalCreativePanel';
import * as resourceApi from '../../services/asset-resource-api';

const { request, uploadImage } = vi.hoisted(() => ({ request: vi.fn(), uploadImage: vi.fn() }));
vi.mock('../../services/fission-pipeline-api', () => ({ originalFissionApi: { request, uploadImage } }));
const product = { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['image1'], revision: 'revision1' };
const video = { configId: 'connection1', model: 'video1', size: '720x1280', durationSeconds: 30, connections: [{ id: 'connection1', name: '视频连接', model: 'video1' }], canEdit: true };

function setup(videoResponse = video, loadError?: Error) {
  const onReady = vi.fn(), onProductSaved = vi.fn();
  request.mockImplementation(async (path: string, method: string, body: any) => {
    if (loadError) throw loadError;
    if (path.endsWith('download-url')) return { url: 'https://media.example/product.png' };
    if (path.endsWith('video-config')) return method === 'PUT' ? body : videoResponse;
    return method === 'PUT' ? { ...body, revision: 'revision2' } : product;
  });
  render(<OriginalCreativePanel productId="product1" busy={false} method={null} onReady={onReady} onProductSaved={onProductSaved} />);
  return { onReady, onProductSaved };
}
describe('原创改编资料与生成条件', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  it('商品图通过平台鉴权接口预览，不向浏览器暴露私有存储地址', async () => {
    setup();
    const image = await screen.findByAltText('真实商品图 1');
    expect(image.getAttribute('src')).toMatch(/\/api\/v1\/assets\/image1\/content$/);
    expect(request.mock.calls.some(([path]) => path.endsWith('/download-url'))).toBe(false);
  });
  it('保存商品图片到资源中心并防止重复提交', async () => {
    const save = vi.spyOn(resourceApi, 'saveAssetToResourceCenter').mockResolvedValue();
    setup();
    const button = await screen.findByRole('button', { name: '保存到资源中心' });
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledWith('image1', '白色水杯商品图'));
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
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: 'video2' } });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection1', model: 'video2', size: '720x1280', durationSeconds: 30 });
    expect(screen.getByRole('option', { name: '视频连接' })).toBeInTheDocument();
  });
  it('普通用户不展示视频连接、模型 ID 和技术说明', async () => {
    setup({ ...video, canEdit: false });
    await waitFor(() => expect(screen.getByText('视频生成配置已由平台统一管理，可直接生成内容。')).toBeInTheDocument());
    expect(screen.queryByText(/AI 视频生成连接/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频生成连接')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频模型')).not.toBeInTheDocument();
    expect(screen.queryByText(/填写视频接口支持的模型 ID/)).not.toBeInTheDocument();
  });
  it.each(['', '   '])('视频模型为空或仅空格时阻止保存并明确提示填写模型 ID (%j)', async model => {
    const { onReady } = setup({ ...video, model, connections: [{ ...video.connections[0], model: '' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('请填写视频模型 ID');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
  });
  it('选择连接后自动匹配该连接配置的模型，保存前阻止生成', async () => {
    const { onReady } = setup({ ...video, configId: '', model: '' });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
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
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    expect(screen.getByLabelText('视频模型')).toHaveValue('video1');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
  });
  it('切换连接替换旧模型且保留画幅和时长，仍允许手动覆盖', async () => {
    const { onReady } = setup({ ...video, model: 'custom-video', durationSeconds: 45, connections: [...video.connections, { id: 'connection2', name: '第二个连接', model: '  minimax-h3  ' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    expect(screen.getByLabelText('视频模型')).toHaveValue('custom-video');
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection2' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('minimax-h3');
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: 'custom-second-video' } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection2', model: 'custom-second-video', size: '720x1280', durationSeconds: 45 });
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection1' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('video1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('平台分配的视频模型对普通用户直接就绪且不展示模型详情', async () => {
    const { onReady } = setup({ ...video, configId: 'platform:video_generation', model: 'platform-video', canEdit: false,
      connections: [{ id: 'platform:video_generation', name: '平台统一分配的视频模型', model: 'platform-video' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.getByText('视频生成配置已由平台统一管理，可直接生成内容。')).toBeInTheDocument();
    expect(screen.queryByText(/AI 视频生成连接/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频模型')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('视频生成连接')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('成片时长')).not.toBeInTheDocument();
  });
  it('加载时保留手动保存的模型，不因连接默认模型不同而覆盖', async () => {
    const { onReady } = setup({ ...video, model: 'custom-video' });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    fireEvent.change(screen.getByLabelText('视频生成连接'), { target: { value: 'connection1' } });
    expect(screen.getByLabelText('视频模型')).toHaveValue('custom-video');
    expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true });
  });
  it.each(['', 'connection2'])('清空连接或切换到无模型连接不会残留上一个模型 (%j)', async configId => {
    const { onReady } = setup({ ...video, connections: [...video.connections, { id: 'connection2', name: '空模型连接', model: '' }] });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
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
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('请选择视频生成连接');
    expect(request).not.toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.anything());
  });
  it('保存时去掉模型 ID 两端空格', async () => {
    const { onReady } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    fireEvent.change(screen.getByLabelText('视频模型'), { target: { value: '  video2  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', { configId: 'connection1', model: 'video2', size: '720x1280', durationSeconds: 30 }));
    await waitFor(() => expect(screen.getByLabelText('视频模型')).toHaveValue('video2'));
  });
  it('保存新时长后使旧分镜失效，重复保存相同时长不再清空', async () => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    expect(screen.getByLabelText('成片时长')).toHaveValue('30');
    fireEvent.change(screen.getByLabelText('成片时长'), { target: { value: '45' } });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ durationSeconds: 45 }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.getByRole('status')).toHaveTextContent('请重新生成分镜');
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('视频生成配置已保存'));
    expect(onProductSaved).toHaveBeenCalledOnce();
  });
  it.each([5, 15, 30, 45, 60, 120, 180])('仅提供七档时长并正确保存 %s 秒', async seconds => {
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    const select = screen.getByLabelText('成片时长') as HTMLSelectElement;
    expect(Array.from(select.options, option => Number(option.value))).toEqual([5, 15, 30, 45, 60, 120, 180]);
    fireEvent.change(select, { target: { value: String(seconds) } });
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('fission-pipeline/video-config', 'PUT', expect.objectContaining({ durationSeconds: seconds })));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(onProductSaved).toHaveBeenCalledTimes(seconds === 30 ? 0 : 1);
  });
  it('旧的 24 秒配置需确认保存新时长，保存后使旧分镜失效', async () => {
    const { onReady, onProductSaved } = setup({ ...video, durationSeconds: 24 });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: false }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    expect(screen.getByLabelText('成片时长')).toHaveValue('30');
    expect(onProductSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存视频生成配置' }));
    await waitFor(() => expect(onProductSaved).toHaveBeenCalledOnce());
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    expect(screen.getByRole('status')).toHaveTextContent('请重新生成分镜');
  });
  it.each([5, 60])('加载已保存的 %s 秒成片时长', async seconds => {
    const { onReady } = setup({ ...video, durationSeconds: seconds });
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.click(screen.getByText(/AI 视频生成连接/));
    expect(screen.getByLabelText('成片时长')).toHaveValue(String(seconds));
  });
  it('上传失败显示原因，并保留已确认商品图和资料', async () => {
    uploadImage.mockRejectedValueOnce(new Error('图片上传失败，请重试'));
    const { onReady, onProductSaved } = setup();
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith({ product: true, video: true }));
    fireEvent.change(screen.getByLabelText(/真实商品图片/), { target: { files: [new File(['image'], 'product.png', { type: 'image/png' })] } });
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('图片上传失败，请重试');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '真实商品图 1' })).toBeInTheDocument();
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
