import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  uploadImage: vi.fn(),
  uploadVideo: vi.fn(),
}));

vi.mock('../../services/api-client', () => ({ apiClient: { assets: { uploadVideo: mocks.uploadVideo } } }));
vi.mock('../../services/api-config', () => ({ apiBaseUrl: 'https://platform.example' }));
vi.mock('../../services/fission-pipeline-api', () => ({ originalFissionApi: { request: mocks.request, uploadImage: mocks.uploadImage } }));

import { ProductRecreationPrep } from './ProductRecreationPrep';

const sessionId = 'session-1';
const brief = { name: '复刻素材', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] };

function renderPrep(onReferenceVideoUploaded = vi.fn()) {
  const onSessionChange = vi.fn();
  render(<ProductRecreationPrep onSessionChange={onSessionChange} onReferenceVideoUploaded={onReferenceVideoUploaded} />);
  return { onReferenceVideoUploaded, onSessionChange };
}

describe('ProductRecreationPrep', () => {
  it('creates and loads an independent recreation session', async () => {
    mocks.request.mockImplementation(async (path: string, method = 'GET') => {
      if (path === 'recreation-sessions' && method === 'POST') return { id: sessionId, ...brief };
      return brief;
    });
    const { onSessionChange } = renderPrep();

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('recreation-sessions', 'POST'));
    expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}`);
    expect(onSessionChange).toHaveBeenCalledWith(sessionId);
    expect(screen.getByLabelText('复刻素材准备')).toBeInTheDocument();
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
    expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}/images`, 'PUT', { imageAssetIds: ['image-1'] });
    expect(screen.getByRole('status')).toHaveTextContent('已上传 1 张复刻参考图');
  });

  it('requires rights confirmation, then marks the workflow ready when reference images exist', async () => {
    const onReferenceVideoUploaded = vi.fn();
    mocks.request.mockImplementation(async (path: string, method = 'GET') =>
      path === 'recreation-sessions' && method === 'POST' ? { id: sessionId, ...brief } : { ...brief, imageAssetIds: ['image-1'] });
    mocks.uploadVideo.mockResolvedValue({ id: 'video-1' });
    renderPrep(onReferenceVideoUploaded);

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(`recreation-sessions/${sessionId}`));

    fireEvent.change(screen.getByLabelText('上传爆款参考视频'), {
      target: { files: [new File(['video'], 'viral.mp4', { type: 'video/mp4' })] },
    });
    const uploadButton = screen.getByRole('button', { name: '上传并进入裂变' });
    expect(uploadButton).toBeDisabled();
    fireEvent.click(screen.getByLabelText('我确认拥有该视频的使用权'));
    fireEvent.click(uploadButton);

    await waitFor(() => expect(mocks.uploadVideo).toHaveBeenCalledWith(expect.any(File), null, 'viral', expect.objectContaining({
      recreationSessionId: sessionId, usageRightsConfirmed: true, referenceVideo: true,
    })));
    expect(onReferenceVideoUploaded).toHaveBeenCalledWith('video-1', true);
    expect(screen.getByRole('status')).toHaveTextContent('参考素材准备完成，正在进入裂变分析');
  });
});
