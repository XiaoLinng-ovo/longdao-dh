import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  uploadImage: vi.fn(),
  uploadVideo: vi.fn(),
  getFissionSource: vi.fn(),
}));

vi.mock('../../services/api-client', () => ({ apiClient: { assets: { uploadVideo: mocks.uploadVideo }, videos: { getFissionSource: mocks.getFissionSource } } }));
vi.mock('../../services/api-config', () => ({ apiBaseUrl: 'https://platform.example' }));
vi.mock('../../services/fission-pipeline-api', () => ({ originalFissionApi: { request: mocks.request, uploadImage: mocks.uploadImage } }));
vi.mock('../../components/ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../../test/resource-picker-double')).ResourcePickerButtonDouble }));

import { ProductRecreationPrep } from './ProductRecreationPrep';

const sessionId = 'session-1';
const brief = { name: '复刻素材', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] };

function renderPrep(onReferenceVideoUploaded = vi.fn()) {
  const onSessionChange = vi.fn();
  render(<ProductRecreationPrep onSessionChange={onSessionChange} onReferenceVideoUploaded={onReferenceVideoUploaded} />);
  return { onReferenceVideoUploaded, onSessionChange };
}

describe('ProductRecreationPrep', () => {
  beforeEach(() => vi.resetAllMocks());

  it('groups each material module into its own named card with a separate header and image toolbar',async()=>{
    mocks.request.mockResolvedValue(brief);
    render(<ProductRecreationPrep recreationSessionId={sessionId} onSessionChange={vi.fn()} />);
    await waitFor(()=>expect(screen.getByLabelText('上传复刻参考图')).toBeEnabled());
    const imageCard=screen.getByRole('article',{name:'主体参考图'});
    const videoCard=screen.getByRole('article',{name:'参考视频'});
    expect(imageCard.querySelector('header')).toContainElement(within(imageCard).getByRole('heading',{name:'主体参考图'}));
    expect(videoCard.querySelector('header')).toContainElement(within(videoCard).getByRole('heading',{name:'参考视频'}));
    expect(within(imageCard).getByRole('group',{name:'主体参考图操作'})).toContainElement(screen.getByLabelText('上传复刻参考图'));
    expect(within(imageCard).getByText('0/4 张')).toBeInTheDocument();
    expect(within(videoCard).getByText('0 条')).toBeInTheDocument();
    expect(screen.queryByText('尚未保存主体参考图')).not.toBeInTheDocument();
    expect(screen.queryByText('尚未选择参考视频')).not.toBeInTheDocument();
  });

  it('saves reused image IDs to the current session without uploading', async () => {
    mocks.request.mockImplementation(async (_path: string, method = 'GET', body?: { imageAssetIds: string[] }) =>
      method === 'PUT' ? { ...brief, imageAssetIds: body?.imageAssetIds ?? [] } : brief);
    const onSessionChange = vi.fn();
    render(<ProductRecreationPrep recreationSessionId={sessionId} onSessionChange={onSessionChange} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'pick-reference-image' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'pick-reference-image' }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}/images`, 'PUT', { imageAssetIds: ['asset-picked'] }, expect.any(AbortSignal)));
    expect(await screen.findByAltText('复刻参考图 1')).toBeInTheDocument();
    expect(mocks.uploadImage).not.toHaveBeenCalled();
  });

  it('uses session material IDs rather than asset IDs for reused reference videos', async () => {
    mocks.request.mockResolvedValue(brief);
    const changed = vi.fn(), uploaded = vi.fn();
    render(<ProductRecreationPrep recreationSessionId={sessionId} selectedVideoIds={['existing-material']} onSelectedVideoIdsChange={changed} onReferenceVideoUploaded={uploaded} onSessionChange={vi.fn()} />);
    const picker = screen.getByRole('button', { name: 'pick-reference-video' });
    await waitFor(() => expect(picker).toBeEnabled());
    expect(picker).toHaveAttribute('data-session', sessionId);
    fireEvent.click(picker);
    await waitFor(() => expect(changed).toHaveBeenCalledWith(['existing-material', 'material-picked']));
    expect(uploaded).not.toHaveBeenCalled();
    expect(mocks.uploadVideo).not.toHaveBeenCalled();
  });

  it('creates and loads an independent recreation session', async () => {
    mocks.request.mockImplementation(async (path: string, method = 'GET') => {
      if (path === 'recreation-sessions' && method === 'POST') return { id: sessionId, ...brief };
      return brief;
    });
    const { onSessionChange } = renderPrep();

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('recreation-sessions', 'POST', {}));
    expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}`);
    expect(onSessionChange).toHaveBeenCalledWith(sessionId, []);
    expect(screen.getByLabelText('复刻素材准备')).toBeInTheDocument();
  });

  it('sends a new creation request when retrying a failed creation', async () => {
    mocks.request.mockRejectedValueOnce(new Error('请求暂时失败'))
      .mockResolvedValueOnce({ id: sessionId, ...brief })
      .mockResolvedValueOnce(brief);
    const { onSessionChange } = renderPrep();

    expect(await screen.findByRole('alert')).toHaveTextContent('请求暂时失败');
    expect(screen.getByLabelText('上传复刻参考图')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(onSessionChange).toHaveBeenCalledWith(sessionId, []));
    expect(mocks.request.mock.calls.filter(([path]) => path === 'recreation-sessions')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('上传复刻参考图')).toBeEnabled();
  });

  it('reuses the created session when only loading its details failed', async () => {
    mocks.request.mockResolvedValueOnce({ id: sessionId, ...brief })
      .mockRejectedValueOnce(new Error('资料读取失败'))
      .mockResolvedValueOnce(brief);
    const { onSessionChange } = renderPrep();

    expect(await screen.findByRole('alert')).toHaveTextContent('资料读取失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(onSessionChange).toHaveBeenCalledWith(sessionId, []));
    expect(mocks.request.mock.calls.filter(([path]) => path === 'recreation-sessions')).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([path]) => path === 'recreation-sessions/' + sessionId)).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads an existing session without creating another one', async () => {
    mocks.request.mockResolvedValue(brief);
    const onSessionChange = vi.fn();
    render(<ProductRecreationPrep recreationSessionId={sessionId} onSessionChange={onSessionChange} />);

    await waitFor(() => expect(onSessionChange).toHaveBeenCalledWith(sessionId, []));
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith('recreation-sessions/' + sessionId);
  });

  it('stores uploaded reference images on the independent session', async () => {
    mocks.request.mockImplementation(async (_path: string, method = 'GET', body?: { imageAssetIds: string[] }) =>
      _path === 'recreation-sessions' && method === 'POST' ? { id: sessionId, ...brief } : method === 'PUT' ? { ...brief, imageAssetIds: body?.imageAssetIds ?? [] } : brief);
    mocks.uploadImage.mockResolvedValue('image-1');
    renderPrep();

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}`));
    fireEvent.change(screen.getByLabelText('上传复刻参考图'), {
      target: { files: [new File(['image'], 'reference.jpg', { type: 'image/jpeg' })] },
    });

    await waitFor(() => expect(mocks.uploadImage).toHaveBeenCalledOnce());
    expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}/images`, 'PUT', { imageAssetIds: ['image-1'] }, undefined);
    expect(screen.getByRole('status')).toHaveTextContent('已上传 1 张复刻参考图');
  });

  it('requires rights confirmation and saves the video without continuing automatically', async () => {
    const onContinue = vi.fn();
    const onReferenceVideoUploaded = vi.fn();
    mocks.request.mockImplementation(async (path: string, method = 'GET') =>
      path === 'recreation-sessions' && method === 'POST' ? { id: sessionId, ...brief } : { ...brief, imageAssetIds: ['image-1'] });
    mocks.uploadVideo.mockResolvedValue({ id: 'video-1', title: '已上传视频', ingestState: 'workspace_ready' });
    render(<ProductRecreationPrep onSessionChange={vi.fn()} onReferenceVideoUploaded={onReferenceVideoUploaded} onContinue={onContinue} />);

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}`));

    fireEvent.change(screen.getByLabelText('上传爆款参考视频'), {
      target: { files: [new File(['video'], 'viral.mp4', { type: 'video/mp4' })] },
    });
    const uploadButton = screen.getByRole('button', { name: '上传并保存视频' });
    expect(uploadButton).toBeDisabled();
    fireEvent.click(screen.getByLabelText('我确认拥有该视频的使用权'));
    fireEvent.click(uploadButton);

    await waitFor(() => expect(mocks.uploadVideo).toHaveBeenCalledWith(expect.any(File), null, 'viral', expect.objectContaining({
      recreationSessionId: sessionId, usageRightsConfirmed: true, referenceVideo: true,
    })));
    expect(onReferenceVideoUploaded).toHaveBeenCalledWith('video-1');
    expect(onContinue).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: '继续创作' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '继续创作' }));
    expect(onContinue).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('参考视频已入库。准备完成后可继续创作。');
  });
  it('shows missing prerequisites and never starts creation on mount or rerender', async () => {
    mocks.request.mockResolvedValue(brief);
    const onContinue = vi.fn();
    const props = { recreationSessionId: sessionId, onSessionChange: vi.fn(), onContinue };
    const view = render(<ProductRecreationPrep {...props} />);
    await waitFor(() => expect(screen.getByLabelText('上传复刻参考图')).toBeEnabled());
    view.rerender(<ProductRecreationPrep {...props} />);
    expect(screen.getByLabelText('素材准备状态')).toHaveTextContent('至少保存 1 张主体参考图');
    expect(screen.getByLabelText('素材准备状态')).toHaveTextContent('上传或从素材库选择至少 1 条参考视频');
    expect(screen.getByRole('button', { name: '继续创作' })).toBeDisabled();
    expect(onContinue).not.toHaveBeenCalled();
    expect(mocks.uploadVideo).not.toHaveBeenCalled();
    expect(mocks.request.mock.calls.every(([, method]) => !method || method === 'GET')).toBe(true);
  });

  it('restores saved videos without creating tasks and rejects a preview-only source', async () => {
    mocks.request.mockResolvedValue({ ...brief, imageAssetIds: ['image-1'], sourceVideoIds: ['video-1'] });
    mocks.getFissionSource.mockResolvedValue({ material: { id: 'video-1', title: '公共库预览', previewUrl: '/preview.mp4', ingestState: 'shared_preview' } });
    const onContinue = vi.fn();
    render(<ProductRecreationPrep recreationSessionId={sessionId} onSessionChange={vi.fn()} onContinue={onContinue} />);
    expect(await screen.findByText('公共库预览')).toBeInTheDocument();
    expect(screen.getByLabelText('素材准备状态')).toHaveTextContent('1 条参考视频尚未就绪');
    expect(screen.getByRole('button', { name: '继续创作' })).toBeDisabled();
    expect(mocks.getFissionSource).toHaveBeenCalledWith('video-1', []);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('retries failed source reads without recreating the session or losing images', async () => {
    mocks.request.mockResolvedValue({ ...brief, imageAssetIds: ['image-1'] });
    mocks.getFissionSource.mockRejectedValueOnce(new Error('参考素材已过期'))
      .mockResolvedValueOnce({ material: { id: 'video-1', title: '恢复的参考视频', ingestState: 'workspace_linked' } });
    render(<ProductRecreationPrep recreationSessionId={sessionId} selectedVideoIds={['video-1']} onSessionChange={vi.fn()} onContinue={vi.fn()} />);
    expect(await screen.findByText('参考素材已过期')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续创作' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重试读取视频' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '继续创作' })).toBeEnabled());
    expect(screen.getByAltText('复刻参考图 1')).toBeInTheDocument();
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith('recreation-sessions/' + sessionId);
  });

  it('uses explicit library selection and resets rights when the local file changes', async () => {
    mocks.request.mockResolvedValue(brief);
    const onChooseLibrary = vi.fn();
    render(<ProductRecreationPrep recreationSessionId={sessionId} onSessionChange={vi.fn()} onChooseLibrary={onChooseLibrary} />);
    await waitFor(() => expect(screen.getByLabelText('上传复刻参考图')).toBeEnabled());
    const input = screen.getByLabelText('上传爆款参考视频');
    fireEvent.change(input, { target: { files: [new File(['a'], 'first.mp4', { type: 'video/mp4' })] } });
    fireEvent.click(screen.getByLabelText('我确认拥有该视频的使用权'));
    expect(screen.getByRole('button', { name: '上传并保存视频' })).toBeEnabled();
    fireEvent.change(input, { target: { files: [new File(['b'], 'second.mp4', { type: 'video/mp4' })] } });
    expect(screen.getByLabelText('我确认拥有该视频的使用权')).not.toBeChecked();
    expect(screen.getByRole('button', { name: '上传并保存视频' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '从素材库选择' }));
    expect(onChooseLibrary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '打开素材库' }));
    expect(onChooseLibrary).toHaveBeenCalledOnce();
  });

  it('blocks continuing with an unsaved local video even when other sources are ready', async () => {
    mocks.request.mockResolvedValue({ ...brief, imageAssetIds: ['image-1'] });
    mocks.getFissionSource.mockResolvedValue({ material: { id: 'video-1', title: '现有参考视频', ingestState: 'workspace_ready' } });
    render(<ProductRecreationPrep recreationSessionId={sessionId} selectedVideoIds={['video-1']} onSessionChange={vi.fn()} onContinue={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '继续创作' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('上传爆款参考视频'), { target: { files: [new File(['a'], 'pending.mp4', { type: 'video/mp4' })] } });
    expect(screen.getByRole('button', { name: '继续创作' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '取消选择本地视频' }));
    expect(screen.getByRole('button', { name: '继续创作' })).toBeEnabled();
  });

});
