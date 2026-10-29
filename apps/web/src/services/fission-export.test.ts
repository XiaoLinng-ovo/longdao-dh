import { Blob as NodeBlob } from 'node:buffer';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoMaterial } from '../features/workspace/types';
import { createMaterialsExcel, createVideoZip, materialVideoFileName, MAX_VIDEO_ZIP_BYTES, saveExport } from './fission-export';

const mp4 = new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 105, 115, 111, 109]);
const material: VideoMaterial = {
  id: 'm1', assetId: 'a1', productId: 'p1', title: '三资堂商品展示', creatorName: 'AI', platform: 'Douyin',
  views: 0, conversionRate: 0, durationSeconds: 15, sourceUrl: 'https://media.example/1.mp4?token=secret',
  spokenScript: '真实商品口播\n第二行', publishCopy: '新品展示 #三资堂', generationTaskId: 'task1', mediaRendered: true,
};
const options = () => ({ signal: new AbortController().signal });
const videoResponse = () => new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function readSheet(blob: Blob) {
  const files = unzipSync(await bytes(blob));
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml');
  const xml = parse('xl/worksheets/sheet1.xml');
  const sharedStrings = files['xl/sharedStrings.xml'] ? Array.from(parse('xl/sharedStrings.xml').getElementsByTagName('si'), item => item.textContent) : [];
  const cells = new Map(Array.from(xml.getElementsByTagName('c'), cell => {
    const type = cell.getAttribute('t');
    const text = type === 'inlineStr' ? cell.getElementsByTagName('t')[0]?.textContent : cell.getElementsByTagName('v')[0]?.textContent;
    return [cell.getAttribute('r'), { type, value: type === 's' ? sharedStrings[Number(text)] : text }];
  }));
  return { xml, cells, workbook: parse('xl/workbook.xml'), styles: parse('xl/styles.xml') };
}

describe('fission exports', () => {
  beforeEach(() => { vi.stubGlobal('Blob', NodeBlob); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('creates a real XLSX workbook with readable columns, numeric duration and verbatim copy', async () => {
    const blob = await createMaterialsExcel([material]);
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const sheet = await readSheet(blob);
    expect(sheet.workbook.getElementsByTagName('sheet')[0].getAttribute('name')).toBe('视频素材表');
    expect(sheet.xml.getElementsByTagName('row')).toHaveLength(2);
    expect(Array.from('ABCDEFGHIJ', column => sheet.cells.get(`${column}1`)?.value)).toEqual(['序号', '视频文件名', '标题', '时长（秒）', '口播', '发布文案', '素材编号', '商品编号', '生成任务编号', '视频状态']);
    expect(Array.from('ABCDEFGHIJ', column => sheet.cells.get(`${column}2`)?.value)).toEqual(['1', '001_三资堂商品展示.mp4', material.title, '15', material.spokenScript, material.publishCopy, 'm1', 'p1', 'task1', '可下载']);
    expect(sheet.cells.get('D2')?.type).not.toBe('s');
    expect(sheet.styles.getElementsByTagName('b')).toHaveLength(1);
    expect(sheet.xml.getElementsByTagName('col')[4].getAttribute('width')).toBe('60');
    expect(strFromU8(unzipSync(await bytes(blob))['xl/worksheets/sheet1.xml'])).not.toContain('token=secret');
  });

  it('keeps formula-like user text as strings, removes invalid XML characters and handles unavailable files', async () => {
    const blob = await createMaterialsExcel([{ ...material, title: '=HYPERLINK("evil")', spokenScript: '+cmd\u0000', publishCopy: '@SUM(1)', sourceUrl: undefined }]);
    const sheet = await readSheet(blob);
    expect(sheet.cells.get('C2')?.value).toBe('=HYPERLINK("evil")');
    expect(['s', 'inlineStr']).toContain(sheet.cells.get('C2')?.type);
    expect(sheet.xml.getElementsByTagName('f')).toHaveLength(0);
    expect(sheet.cells.get('E2')?.value).toBe('+cmd');
    expect(sheet.cells.get('F2')?.value).toBe('@SUM(1)');
    expect(sheet.cells.get('J2')?.value).toBe('文件暂不可用');
  });

  it('exports demo titles without inventing video files, duration or scripts', async () => {
    const sheet = await readSheet(await createMaterialsExcel([], ['裂变视频 1']));
    expect(sheet.cells.get('C2')?.value).toBe('裂变视频 1');
    expect(sheet.cells.get('D2')).toBeUndefined();
    expect(sheet.cells.get('J2')?.value).toBe('演示素材（无视频文件）');
  });

  it('creates a ZIP containing original MP4 bytes and distinct, Chinese filenames', async () => {
    const fetchFile = vi.fn().mockImplementation(videoResponse);
    vi.stubGlobal('fetch', fetchFile);
    const onProgress = vi.fn();
    const result = await createVideoZip([material, { ...material, id: 'm2', sourceUrl: 'https://media.example/2.mp4' }], { ...options(), onProgress });
    const files = unzipSync(await bytes(result.blob));
    expect(result).toMatchObject({ downloaded: 2, failed: 0 });
    expect(result.blob.type).toBe('application/zip');
    expect(Object.keys(files)).toEqual(['001_三资堂商品展示.mp4', '002_三资堂商品展示.mp4']);
    expect(files['001_三资堂商品展示.mp4']).toEqual(mp4);
    expect(fetchFile).toHaveBeenNthCalledWith(1, material.sourceUrl, { signal: expect.any(AbortSignal) });
    expect(onProgress).toHaveBeenLastCalledWith(2, 2);
  });

  it('retains successful videos and lists HTTP failures and unavailable files inside the ZIP', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(videoResponse()).mockResolvedValueOnce(new Response('', { status: 403 })));
    const result = await createVideoZip([material, { ...material, id: 'm2' }, { ...material, id: 'm3', assetId: undefined }], options());
    const files = unzipSync(await bytes(result.blob));
    expect(result).toMatchObject({ downloaded: 1, failed: 2 });
    expect(Object.keys(files)).toEqual(['001_三资堂商品展示.mp4', '下载失败清单.txt']);
    const failureList = strFromU8(files['下载失败清单.txt']);
    expect(failureList).toContain('002_三资堂商品展示.mp4：下载失败（HTTP 403）');
    expect(failureList).toContain('003_三资堂商品展示.mp4：文件暂不可用');
    expect(failureList).not.toContain('token=secret');
  });

  it.each([
    ['JSON error', () => new Response('{"error":"expired"}', { headers: { 'Content-Type': 'application/json' } })],
    ['HTML error', () => new Response('<html>error</html>', { headers: { 'Content-Type': 'text/html' } })],
    ['empty file', () => new Response(new Uint8Array())],
    ['non-MP4', () => new Response('this is not an mp4 video')],
  ])('does not create a misleading ZIP when all files fail: %s', async (_, response) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(response));
    await expect(createVideoZip([material], options())).rejects.toThrow('未能下载任何视频');
  });

  it('rejects an archive over the memory limit without buffering the oversized file', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(mp4, { headers: { 'Content-Length': String(MAX_VIDEO_ZIP_BYTES + 1) } })));
    await expect(createVideoZip([material], options())).rejects.toThrow('超过 256 MB');
  });

  it('does not fetch files when no rendered video is available', async () => {
    const fetchFile = vi.fn();
    vi.stubGlobal('fetch', fetchFile);
    await expect(createVideoZip([{ ...material, mediaRendered: false }], options())).rejects.toThrow('暂无可下载');
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('stops after cancellation and never returns a partial ZIP', async () => {
    const controller = new AbortController();
    const fetchFile = vi.fn().mockImplementation(videoResponse);
    vi.stubGlobal('fetch', fetchFile);
    await expect(createVideoZip([material, { ...material, id: 'm2' }], {
      signal: controller.signal,
      onProgress: completed => { if (completed === 1) controller.abort(); },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchFile).toHaveBeenCalledOnce();
  });

  it('cancels the network request and reports timeouts', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })));
    const promise = createVideoZip([material], options());
    const assertion = expect(promise).rejects.toThrow('视频下载超时');
    await vi.advanceTimersByTimeAsync(120_001);
    await assertion;
  });

  it('sanitizes filesystem paths and keeps filenames unique by sequence', () => {
    expect(materialVideoFileName({ title: '../恶意\\标题:*?\u0000' }, 6)).toBe('007_.._恶意_标题____.mp4');
    expect(materialVideoFileName({ title: ' . ' }, 0)).toBe('001_视频.mp4');
    expect(materialVideoFileName({ title: 'CON' }, 0)).toBe('001_CON.mp4');
  });

  it('cleans up temporary download anchors and revokes their object URLs', () => {
    vi.useFakeTimers();
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn().mockReturnValue('blob:export'); static revokeObjectURL = revokeObjectURL; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    saveExport(new Blob(['data']), '视频素材表.xlsx');
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
  });
});
