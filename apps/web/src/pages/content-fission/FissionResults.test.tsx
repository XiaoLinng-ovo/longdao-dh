import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VideoMaterial } from '../../features/workspace/types';
import { FissionResults } from './FissionResults';
import * as exportApi from '../../services/fission-export';
import * as resourceApi from '../../services/asset-resource-api';

const material: VideoMaterial = {
  id: 'result-1', assetId: 'asset-1', productId: 'product-1', title: 'Generated video',
  creatorName: 'AI', platform: 'Douyin', views: 0, conversionRate: 0, durationSeconds: 5,
  sourceUrl: 'https://media.example/video.mp4?signature=first', mediaRendered: true,
};
const props = { results: [], serverMode: true, onExportJson: vi.fn(), onPush: vi.fn() };

describe('FissionResults playback', () => {
  it('shows measured output instead of rounded storage duration and keeps the full video downloadable',()=>{
    render(<FissionResults {...props} generatedMaterials={[{...material,durationSeconds:16,generationBasis:{audioSource:'model-native',scriptValidation:'passed',visualValidation:'not-assessed',mediaDuration:{targetSeconds:15,measuredSeconds:15.648,adjusted:true}}}]}/>);
    expect(screen.getByText('目标 15 秒 · 实际 15.648 秒')).toBeVisible();
    expect(screen.getByText('已保留完整原声音画，实际时长有小幅延长')).toBeVisible();
    expect(screen.getByRole('button',{name:'下载视频'})).toBeEnabled();
  });
  it('keeps warning-qualified videos downloadable and displays the actual style issue',()=>{
    const {container}=render(<FissionResults {...props} generatedMaterials={[{...material,generationBasis:{audioSource:'tts',scriptValidation:'not-requested',visualValidation:'sampled-qualified-with-warnings',qualityWarnings:[{shotIndex:1,dimension:'pace',reason:'节奏略慢，商品身份和必需演示已核对'}]}}]}/>);
    expect(container.querySelector('video')).not.toBeNull();
    expect(screen.getByRole('button',{name:'下载视频'})).toBeEnabled();
    fireEvent.click(screen.getByText('制作依据'));
    expect(screen.getByText('镜头 1 · 节奏')).toBeVisible();
    expect(screen.getByText('节奏略慢，商品身份和必需演示已核对')).toBeVisible();
  });
  it('distinguishes sampled output review from frame-by-frame or human verification',()=>{
    const {rerender}=render(<FissionResults {...props} generatedMaterials={[{...material,generationBasis:{audioSource:'model-native',scriptValidation:'passed',visualValidation:'sampled-qualified'}}]}/>);
    fireEvent.click(screen.getByText('制作依据'));
    expect(screen.getByText('采样复核通过，非逐帧或人工核验')).toBeVisible();
    expect(screen.queryByText('尚未自动核验')).not.toBeInTheDocument();
    rerender(<FissionResults {...props} generatedMaterials={[{...material,generationBasis:{audioSource:'model-native',scriptValidation:'passed',visualValidation:'sampled-qualified-with-warnings'}}]}/>);
    expect(screen.getByText('视频已完成，内容检查有提示')).toBeVisible();
    expect(screen.getByText('采样复核通过，有质量提示；非逐帧或人工核验')).toBeVisible();
  });
  it('labels human approval without claiming automatic transcript agreement', () => {
    render(<FissionResults {...props} generatedMaterials={[{...material,generationBasis:{audioSource:'model-native',scriptValidation:'human-approved',visualValidation:'not-assessed'}}]}/>);
    fireEvent.click(screen.getByText('制作依据'));
    expect(screen.getByText('人工核听确认')).toBeVisible();
    expect(screen.queryByText('原声转写与确认口播一致')).not.toBeInTheDocument();
  });
  it('shows advisory warnings without hiding a completed video',()=>{
    const {container}=render(<FissionResults {...props} generatedMaterials={[{...material,generationBasis:{audioSource:'model-native',scriptValidation:'warning',visualValidation:'not-assessed',checkWarnings:[{code:'SPEECH_TIMEOUT',stage:'transcription',shotIndex:1}]}}]}/>);
    expect(container.querySelector('video')).not.toBeNull();
    expect(screen.getByText('视频已完成，内容检查有提示')).toBeVisible();
    fireEvent.click(screen.getByText('制作依据'));
    expect(screen.getByText('存在识别差异或检查不可用，原声已保留')).toBeVisible();
    expect(screen.queryByText('原声转写与确认口播一致')).not.toBeInTheDocument();
  });
  it('shows native audio and saved storyboard provenance without claiming visual validation', () => {
    render(<FissionResults {...props} generatedMaterials={[{ ...material, generationBasis: { audioSource: 'model-native', storyboardRevision: 7, confirmedAt: '2026-11-21T01:02:03Z', scriptValidation: 'passed', visualValidation: 'not-assessed' } }]} />);
    const summary = screen.getByText('制作依据');
    expect(screen.getByText('模型原生音频')).not.toBeVisible();
    fireEvent.click(summary);
    expect(screen.getByText('模型原生音频')).toBeVisible();
    expect(screen.getByText('第 7 版')).toBeVisible();
    expect(screen.getByText('原声转写与确认口播一致')).toBeVisible();
    expect(screen.getByText('尚未自动核验')).toBeVisible();
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('keeps the player, signed source and playback position stable across list refreshes', () => {
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material]} />);
    const player = container.querySelector('video')!;
    player.currentTime = 1.25;
    for (let index = 0; index < 3; index++) {
      rerender(<FissionResults {...props} generatedMaterials={[{ ...material, sourceUrl: `https://media.example/video.mp4?signature=refresh-${index}`, title: 'Updated title' }]} />);
      expect(container.querySelector('video')).toBe(player);
      expect(player.getAttribute('src')).toBe(material.sourceUrl);
      expect(player.currentTime).toBe(1.25);
    }
  });

  it('loads a replacement file even when the material id stays the same', () => {
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material]} />);
    const replacement = { ...material, assetId: 'asset-2', sourceUrl: 'https://media.example/replacement.mp4' };
    rerender(<FissionResults {...props} generatedMaterials={[replacement]} />);
    expect(container.querySelector('video')?.getAttribute('src')).toBe(replacement.sourceUrl);
  });

  it('uses the latest signed source after an error without repeatedly reloading it', () => {
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material]} />);
    const player = container.querySelector('video')!;
    player.currentTime = 2;
    const refreshed = { ...material, sourceUrl: 'https://media.example/video.mp4?signature=fresh' };
    rerender(<FissionResults {...props} generatedMaterials={[refreshed]} />);
    fireEvent.error(player);
    expect(player.getAttribute('src')).toBe(refreshed.sourceUrl);
    player.currentTime = 0;
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(2);
    fireEvent.error(player);
    expect(player.getAttribute('src')).toBe(refreshed.sourceUrl);
    expect(container.querySelector('video')).toBe(player);
  });

  it('resumes playing after recovering an expired source', () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material]} />);
    const player = container.querySelector('video')!;
    Object.defineProperty(player, 'paused', { configurable: true, value: false });
    Object.defineProperty(player, 'duration', { configurable: true, value: 5 });
    player.currentTime = 1.5;
    rerender(<FissionResults {...props} generatedMaterials={[{ ...material, sourceUrl: 'https://media.example/video.mp4?signature=renewed' }]} />);
    fireEvent.error(player);
    player.currentTime = 0;
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(1.5);
    expect(play).toHaveBeenCalledOnce();
  });

  it('keeps playback attached to the right material after result reordering', () => {
    const other = { ...material, id: 'result-2', assetId: 'asset-2', sourceUrl: 'https://media.example/other.mp4' };
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material, other]} />);
    const player = container.querySelectorAll('video')[0];
    player.currentTime = 3;
    rerender(<FissionResults {...props} generatedMaterials={[other, { ...material, sourceUrl: 'https://media.example/video.mp4?signature=new' }]} />);
    expect(container.querySelectorAll('video')[1]).toBe(player);
    expect(player.getAttribute('src')).toBe(material.sourceUrl);
    expect(player.currentTime).toBe(3);
  });

  it('downloads using the latest link while the preview keeps its current link', async () => {
    const fetchFile = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['video']) });
    vi.stubGlobal('fetch', fetchFile);
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn().mockReturnValue('blob:download');
      static revokeObjectURL = vi.fn();
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { container, rerender } = render(<FissionResults {...props} generatedMaterials={[material]} />);
    const freshUrl = 'https://media.example/video.mp4?signature=download';
    rerender(<FissionResults {...props} generatedMaterials={[{ ...material, sourceUrl: freshUrl }]} />);
    fireEvent.click(screen.getByRole('button', { name: '下载视频' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '下载视频' })).toBeEnabled());
    expect(fetchFile).toHaveBeenCalledWith(freshUrl);
    expect(container.querySelector('video')?.getAttribute('src')).toBe(material.sourceUrl);
  });
});

describe('FissionResults exports', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('shows ZIP and Excel actions by default and keeps JSON inside advanced functions', () => {
    render(<FissionResults {...props} generatedMaterials={[material]} />);
    expect(screen.getByRole('button', { name: '批量下载视频' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '导出素材表' })).toBeEnabled();
    expect(screen.getByTestId('content.export.json')).not.toBeVisible();
    fireEvent.click(screen.getByText('高级功能'));
    expect(screen.getByTestId('content.export.json')).toBeVisible();
    fireEvent.click(screen.getByTestId('content.export.json'));
    expect(props.onExportJson).toHaveBeenCalledOnce();
    expect(screen.queryByText('导出清单')).not.toBeInTheDocument();
  });
  it('saves generated video to the resource center and disables duplicate clicks', async () => {
    const save = vi.spyOn(resourceApi, 'saveAssetToResourceCenter').mockResolvedValue();
    const notify = vi.fn();
    render(<FissionResults {...props} onNotify={notify} generatedMaterials={[material]} />);
    fireEvent.click(screen.getByRole('button', { name: '保存到资源中心' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('asset-1', 'Generated video',expect.any(AbortSignal)));
    expect(screen.getByRole('button', { name: '已保存到资源中心' })).toBeDisabled();
    expect(notify).toHaveBeenCalledWith('视频已保存到资源中心');
  });

  it('exports XLSX rather than JSON from the main table action', async () => {
    const blob = new Blob(['xlsx']);
    const createExcel = vi.spyOn(exportApi, 'createMaterialsExcel').mockResolvedValue(blob);
    const save = vi.spyOn(exportApi, 'saveExport').mockImplementation(() => {});
    render(<FissionResults {...props} generatedMaterials={[material]} />);
    fireEvent.click(screen.getByRole('button', { name: '导出素材表' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(blob, '视频素材表.xlsx'));
    expect(createExcel).toHaveBeenCalledWith([material], []);
    expect(screen.getByRole('status')).toHaveTextContent('Excel 素材表已导出');
  });

  it('downloads ZIP, prevents repeated submissions and displays partial failures honestly', async () => {
    let complete!: (value: { blob: Blob; downloaded: number; failed: number }) => void;
    const createZip = vi.spyOn(exportApi, 'createVideoZip').mockImplementation((_materials, { onProgress }) => {
      onProgress?.(1, 2);
      return new Promise(resolve => { complete = resolve; });
    });
    const save = vi.spyOn(exportApi, 'saveExport').mockImplementation(() => {});
    render(<FissionResults {...props} generatedMaterials={[material, { ...material, id: 'other' }]} />);
    fireEvent.click(screen.getByTestId('content.export.zip'));
    expect(screen.getByRole('status')).toHaveTextContent('正在下载视频 1/2');
    expect(screen.getByTestId('content.export.zip')).toBeDisabled();
    expect(screen.getByTestId('content.export')).toBeDisabled();
    const blob = new Blob(['zip']);
    complete({ blob, downloaded: 1, failed: 1 });
    await waitFor(() => expect(save).toHaveBeenCalledWith(blob, '裂变视频.zip'));
    expect(createZip).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('1 条未能下载');
    expect(screen.getByTestId('content.export.zip')).toBeEnabled();
  });

  it('allows cancellation and does not save a cancelled archive', async () => {
    vi.spyOn(exportApi, 'createVideoZip').mockImplementation((_materials, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const save = vi.spyOn(exportApi, 'saveExport').mockImplementation(() => {});
    render(<FissionResults {...props} generatedMaterials={[material]} />);
    fireEvent.click(screen.getByTestId('content.export.zip'));
    fireEvent.click(screen.getByRole('button', { name: '取消批量下载' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已取消导出'));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('content.export.zip')).toBeEnabled();
  });

  it('shows failures and restores actions for retry without creating a file', async () => {
    vi.spyOn(exportApi, 'createVideoZip').mockRejectedValue(new Error('未能下载任何视频，请刷新素材后重试'));
    const save = vi.spyOn(exportApi, 'saveExport').mockImplementation(() => {});
    render(<FissionResults {...props} generatedMaterials={[material]} />);
    fireEvent.click(screen.getByTestId('content.export.zip'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能下载任何视频'));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('content.export.zip')).toBeEnabled();
  });

  it('does not offer fake video downloads for demo or unavailable materials', () => {
    render(<FissionResults {...props} results={['演示视频']} serverMode={false} />);
    expect(screen.getByTestId('content.export.zip')).toBeDisabled();
    expect(screen.getByTestId('content.export')).toBeEnabled();
    expect(screen.queryByRole('button', { name: '保存到资源中心' })).not.toBeInTheDocument();
  });
});
