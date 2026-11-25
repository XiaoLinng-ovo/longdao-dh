import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReferenceImageOptimizer } from './ReferenceImageOptimizer';
import { OptimizationApiError } from '../services/reference-image-api';

const api = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), upload: vi.fn(), prepare: vi.fn() }));
vi.mock('../services/reference-image-api', async importOriginal => ({ ...await importOriginal<typeof import('../services/reference-image-api')>(), referenceImageApi: { create: api.create, send: api.send, prepareMainImage: api.prepare } }));
vi.mock('../services/fission-pipeline-api', () => ({ originalFissionApi: { uploadImage: api.upload } }));
vi.mock('../pages/content-fission/ReferenceImagePreview', () => ({ ReferenceImagePreview: ({ alt }: { alt: string }) => <img alt={alt} /> }));
vi.mock('./ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../test/resource-picker-double')).ResourcePickerButtonDouble }));
const result = { id: 'conversation', messages: [
  { id: 'm1', role: 'user', text: '去除真人', imageAssetId: 'original' },
  { id: 'm2', role: 'assistant', text: '请检查结果', imageAssetId: 'edited' },
] };
const mainImage = { productId: 'product', version: 'a'.repeat(64) };
function setup(images: string[] = ['original'], main?: typeof mainImage) {
  const onApply = vi.fn();
  const view = render(<ReferenceImageOptimizer imageAssetIds={images} mainImage={main} onApply={onApply} />);
  fireEvent.click(screen.getByRole('button', { name: '去优化' }));
  return { onApply, ...view };
}
describe('reference image optimizer', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    api.create.mockResolvedValue({ id: 'conversation', messages: [] });
    api.send.mockResolvedValue(result);
    api.upload.mockResolvedValue('uploaded');
    api.prepare.mockResolvedValue({ assetId: 'main', sourceVersion: mainImage.version });
  });
  afterEach(cleanup);
  it('prefills a product-preserving prompt and restores it for continued edits and new conversations', async () => {
    setup();
    const initial = (screen.getByLabelText('修改要求') as HTMLTextAreaElement).value;
    expect(initial).toContain('本次目标是保留商品、去除真人');
    expect(initial).toContain('服装、鞋帽、佩戴的配饰及手持商品');
    expect(initial).toContain('不要把衣服所在区域填成背景');
    expect(initial).toContain('被遮挡、无法确认的商品结构和细节不要臆造');
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ text: initial }));
    fireEvent.click(screen.getByRole('button', { name: '继续优化' }));
    expect(screen.getByLabelText('修改要求')).toHaveValue(initial);
    fireEvent.change(screen.getByLabelText('修改要求'), { target: { value: '仅保留黑色上衣' } });
    fireEvent.click(screen.getByRole('button', { name: '新一轮优化' }));
    expect(screen.getByLabelText('修改要求')).toHaveValue(initial);
  });
  it('allows users to specify the product without overwriting their instructions', async () => {
    setup();
    const custom = '只保留黑色上衣的拉链和标识，移除真人。';
    fireEvent.change(screen.getByLabelText('修改要求'), { target: { value: custom } });
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ text: custom }));
  });
  it('edits a reused image and only applies the result after explicit confirmation', async () => {
    const { onApply } = setup([]);
    api.send.mockResolvedValueOnce({ id: 'conversation', messages: [
      { id: 'u', role: 'user', text: 'Edit', imageAssetId: 'asset-picked' },
      { id: 'a', role: 'assistant', text: 'Done', imageAssetId: 'edited' },
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'pick-reference-image' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('asset-picked'));
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ imageAssetId: 'asset-picked' }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '用作参考图' }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith('edited', 'asset-picked'));
  });
  it('shows the warning and sends an actual edit then applies the output', async () => {
    const { onApply } = setup();
    expect(screen.getByText('参考图不能包含真人，请先去除真人后再使用。')).toBeVisible();
    expect(screen.getByRole('dialog', { name: '图片优化' })).toBeVisible();
    expect(screen.queryByText('使用前请检查图片中无真人残留。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ action: 'edit', imageAssetId: 'original', requestId: expect.any(String) }));
    fireEvent.click(screen.getByRole('button', { name: '用作参考图' }));
    await screen.findByText('已用作参考图');
    expect(onApply).toHaveBeenCalledWith('edited', 'original');
    fireEvent.click(screen.getByRole('button', { name: '关闭图片优化' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    expect(screen.getByText('请检查结果')).toBeVisible();
  });
  it('requires an image for editing and supports upload inside the dialog', async () => {
    setup([]);
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    expect(screen.getByRole('alert')).toHaveTextContent('请先上传或选择一张图片');
    expect(api.create).not.toHaveBeenCalled();
    const file = new File(['image'], 'reference.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('上传待优化图片'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('uploaded'));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ imageAssetId: 'uploaded' })));
  });
  it('only offers image optimization and keeps missing model errors actionable', async () => {
    api.send.mockRejectedValue(new OptimizationApiError('请管理员分配图片优化模型', 'REFERENCE_IMAGE_MODEL_NOT_CONFIGURED'));
    setup();
    expect(screen.queryByRole('button', { name: '对话' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '处理图片' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请管理员分配图片优化模型');
    expect(api.send).toHaveBeenCalledWith('conversation', expect.objectContaining({ action: 'edit', imageAssetId: 'original' }));
    expect(screen.getByLabelText('修改要求')).not.toBeDisabled();
  });
  it('recovers lost responses with the same idempotency key', async () => {
    api.send.mockRejectedValueOnce(new TypeError('网络断开')).mockResolvedValueOnce(result);
    setup();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '读取上次结果' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send.mock.calls[0][1].requestId).toBe(api.send.mock.calls[1][1].requestId);
  });
  it('keeps the result when applying fails, allowing another attempt', async () => {
    const { onApply } = setup();
    onApply.mockRejectedValueOnce(new Error('最多保留 4 张参考图'));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '用作参考图' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('最多保留 4 张参考图');
    expect(screen.getByAltText('优化后的图片')).toBeVisible();
    expect(screen.getByRole('button', { name: '用作参考图' })).not.toBeDisabled();
  });
  it('prepares the product main image on demand and edits it without a chat model', async () => {
    render(<ReferenceImageOptimizer imageAssetIds={[]} mainImage={mainImage} onApply={vi.fn()} />);
    expect(api.prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('main'));
    expect(api.prepare).toHaveBeenCalledWith('product', mainImage.version, expect.any(AbortSignal));
    expect(screen.getByRole('option', { name: '商品主图 1' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('修改要求'), { target: { value: '去除真人' } });
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    expect(api.send).toHaveBeenLastCalledWith('conversation', expect.objectContaining({ action: 'edit', imageAssetId: 'main' }));
    expect(api.upload).not.toHaveBeenCalled();
    expect(screen.getByAltText('优化前的图片')).toBeVisible();
  });
  it('prefers selected references and does not prepare the product main image', async () => {
    setup(['original'], mainImage);
    expect(screen.getByLabelText('本次处理图片')).toHaveValue('original');
    expect(api.prepare).not.toHaveBeenCalled();
  });
  it('blocks paid requests when main image preparation fails, allows retry and alternative upload', async () => {
    api.prepare.mockRejectedValueOnce(new Error('存储空间不足'));
    setup([], mainImage);
    expect(await screen.findByRole('alert')).toHaveTextContent('存储空间不足');
    expect(screen.getByRole('button', { name: '开始优化' })).toBeDisabled();
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重试读取主图' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('main'));
    expect(api.prepare).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('上传待优化图片'), { target: { files: [new File(['image'], 'replacement.png', { type: 'image/png' })] } });
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('uploaded'));
  });
  it('ignores main image responses after closing and can prepare again on reopening', async () => {
    let resolve!: (value: { assetId: string }) => void;
    api.prepare.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    setup([], mainImage);
    fireEvent.click(screen.getByRole('button', { name: '关闭图片优化' }));
    await act(async () => { resolve({ assetId: 'stale' }); });
    fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('main'));
    expect(screen.queryByRole('option', { name: /stale/ })).not.toBeInTheDocument();
    expect(api.prepare).toHaveBeenCalledTimes(2);
  });
  it('uses the active reference as replacement across unapplied intermediate edits', async () => {
    const { onApply } = setup();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByAltText('优化后的图片');
    api.send.mockResolvedValueOnce({ id: 'conversation', messages: [...result.messages,
      { id: 'u2', role: 'user', text: '继续', imageAssetId: 'edited' }, { id: 'a2', role: 'assistant', text: '第二版', imageAssetId: 'edited2' }] });
    fireEvent.click(screen.getByRole('button', { name: '继续优化' }));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByText('第二版');
    fireEvent.click(screen.getAllByRole('button', { name: '用作参考图' }).at(-1)!);
    await waitFor(() => expect(onApply).toHaveBeenCalledWith('edited2', 'original'));
  });
  it('replaces the previously applied main image result when branching from the original', async () => {
    const applied = vi.fn();
    function Host() {
      const [ids, setIds] = useState<string[]>([]);
      return <ReferenceImageOptimizer imageAssetIds={ids} mainImage={mainImage} onApply={(id, source) => { applied(id, source); setIds(current => current.includes(source!) ? current.map(item => item === source ? id : item) : [...current, id]); }} />;
    }
    api.send.mockResolvedValueOnce({ id: 'conversation', messages: [{ id: 'u', role: 'user', text: '处理', imageAssetId: 'main' }, { id: 'a', role: 'assistant', text: '完成', imageAssetId: 'edited' }] });
    render(<Host />); fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('main'));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '用作参考图' }));
    await screen.findByText('已用作参考图');
    fireEvent.change(screen.getByLabelText('本次处理图片'), { target: { value: 'main' } });
    fireEvent.change(screen.getByLabelText('修改要求'), { target: { value: '重新处理' } });
    api.send.mockResolvedValueOnce({ id: 'conversation', messages: [{ id: 'u', role: 'user', text: '处理', imageAssetId: 'main' }, { id: 'a', role: 'assistant', text: '完成', imageAssetId: 'edited' },
      { id: 'u2', role: 'user', text: '重新处理', imageAssetId: 'main' }, { id: 'a2', role: 'assistant', text: '另一版', imageAssetId: 'edited2' }] });
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await screen.findByText('另一版');
    fireEvent.click(screen.getByRole('button', { name: '用作参考图' }));
    await waitFor(() => expect(applied).toHaveBeenLastCalledWith('edited2', 'edited'));
  });
  it('switches between the main image and applied output without another edit or duplicate reference', async () => {
    const applied = vi.fn();
    function Host() {
      const [ids, setIds] = useState<string[]>([]);
      return <><output data-testid="active-references">{ids.join(',')}</output>
        <ReferenceImageOptimizer imageAssetIds={ids} mainImage={mainImage} onApply={(id, source) => {
          applied(id, source);
          setIds(current => current.includes(source!) ? current.map(item => item === source ? id : item) : [...current, id]);
        }} /></>;
    }
    api.send.mockResolvedValueOnce({ id: 'conversation', messages: [
      { id: 'u', role: 'user', text: '处理', imageAssetId: 'main' },
      { id: 'a', role: 'assistant', text: '完成', imageAssetId: 'edited' },
    ] });
    render(<Host />); fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    await waitFor(() => expect(screen.getByLabelText('本次处理图片')).toHaveValue('main'));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '用作参考图' }));
    await waitFor(() => expect(screen.getByTestId('active-references')).toHaveTextContent(/^edited$/));
    fireEvent.change(screen.getByLabelText('本次处理图片'), { target: { value: 'main' } });
    expect(screen.getByTestId('active-references')).toHaveTextContent(/^edited$/);
    fireEvent.click(screen.getByRole('button', { name: '设为当前参考图' }));
    await waitFor(() => expect(applied).toHaveBeenLastCalledWith('main', 'edited'));
    expect(screen.getByTestId('active-references')).toHaveTextContent(/^main$/);
    expect(screen.getByRole('button', { name: '当前参考图' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '关闭图片优化' }));
    fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    fireEvent.click(screen.getByRole('button', { name: '用作参考图' }));
    await waitFor(() => expect(applied).toHaveBeenLastCalledWith('edited', 'main'));
    expect(screen.getByTestId('active-references')).toHaveTextContent(/^edited$/);
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(api.upload).not.toHaveBeenCalled();
  });
  it('restores the original at the four-reference limit without changing unrelated references', async () => {
    const applied = vi.fn();
    function Host() {
      const [ids, setIds] = useState(['original', 'other-1', 'other-2', 'other-3']);
      return <><output data-testid="active-references">{ids.join(',')}</output>
        <ReferenceImageOptimizer imageAssetIds={ids} onApply={(id, source) => {
          applied(id, source);
          if (!ids.includes(source!) && ids.length === 4) throw new Error('最多保留 4 张参考图');
          setIds(current => current.map(item => item === source ? id : item));
        }} /></>;
    }
    render(<Host />); fireEvent.click(screen.getByRole('button', { name: '去优化' }));
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '用作参考图' }));
    await waitFor(() => expect(screen.getByTestId('active-references')).toHaveTextContent(/^edited,other-1,other-2,other-3$/));
    fireEvent.change(screen.getByLabelText('本次处理图片'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: '设为当前参考图' }));
    await waitFor(() => expect(applied).toHaveBeenLastCalledWith('original', 'edited'));
    expect(screen.getByTestId('active-references')).toHaveTextContent(/^original,other-1,other-2,other-3$/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.send).toHaveBeenCalledTimes(1);
  });
  it('keeps the applied reference when switching fails and allows retry', async () => {
    const { onApply, rerender } = setup();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    fireEvent.click(await screen.findByRole('button', { name: '用作参考图' }));
    await screen.findByText('已用作参考图');
    rerender(<ReferenceImageOptimizer imageAssetIds={['edited']} onApply={onApply} />);
    fireEvent.change(screen.getByLabelText('本次处理图片'), { target: { value: 'original' } });
    onApply.mockRejectedValueOnce(new Error('参考图保存失败'));
    fireEvent.click(screen.getByRole('button', { name: '设为当前参考图' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('参考图保存失败');
    expect(screen.getByRole('button', { name: '已用作参考图' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '设为当前参考图' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '设为当前参考图' }));
    await waitFor(() => expect(onApply).toHaveBeenLastCalledWith('original', 'edited'));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(api.send).toHaveBeenCalledTimes(1);
  });
  it('shows loading while a request is pending and clears it on success', async () => {
    let resolve!: (value: typeof result) => void;
    api.send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    setup();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toHaveTextContent('正在处理…');
    expect(screen.getByRole('status').querySelector('.reference-optimizer-spinner')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '开始优化' })).toBeDisabled();
    await act(async () => { resolve(result); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'false');
  });
  it('clears loading and unlocks the form on failure', async () => {
    let reject!: (reason: Error) => void;
    api.send.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    setup();
    fireEvent.click(screen.getByRole('button', { name: '开始优化' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toBeVisible();
    await act(async () => { reject(new OptimizationApiError('处理失败', 'REFERENCE_IMAGE_UPSTREAM_FAILED')); });
    expect(screen.getByRole('alert')).toHaveTextContent('处理失败');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('button', { name: '开始优化' })).toBeEnabled();
  });
  it('does not submit twice when clicked repeatedly', async () => {
    let resolve!: (value: typeof result) => void;
    api.send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    setup();
    const button = screen.getByRole('button', { name: '开始优化' });
    fireEvent.click(button); fireEvent.click(button);
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    await act(async () => { resolve(result); });
  });
});
