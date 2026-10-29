import type { VideoMaterial } from '../features/workspace/types';
import type { Row, CellObject } from 'write-excel-file/universal';

export const MAX_VIDEO_ZIP_BYTES = 256 * 1024 * 1024;

export function isDownloadableVideo(item: VideoMaterial): boolean {
  return Boolean(item.assetId && item.sourceUrl && item.mediaRendered !== false);
}

export function materialVideoFileName(item: Pick<VideoMaterial, 'title'>, index: number): string {
  const title = item.title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().replace(/[. ]+$/g, '').slice(0, 80).replace(/[. ]+$/g, '') || '视频';
  return `${String(index + 1).padStart(3, '0')}_${title}.mp4`;
}

export function saveExport(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const revokeObjectURL = URL.revokeObjectURL.bind(URL);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try { anchor.click(); } finally {
    anchor.remove();
    window.setTimeout(() => revokeObjectURL(url), 60_000);
  }
}

export async function createMaterialsExcel(materials: Array<VideoMaterial & {fissionSourceVideoId?:string;fissionSourceIndex?:number;fissionVariant?:number}>, results: string[] = []): Promise<Blob> {
  const { default: writeExcelFile } = await import('write-excel-file/universal');
  const cleanText = (value?: string) => (value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 32_767);
  const header: Row = ['序号', '视频文件名', '标题', '时长（秒）', '口播', '发布文案', '素材编号', '商品编号', '生成任务编号', '视频状态', '参考素材编号', '参考素材序号', '裂变版本']
    .map(value => ({ value, type: String, fontWeight: 'bold', textColor: '#FFFFFF', backgroundColor: '#333333', height: 26 }));
  const values = materials.length ? materials.map((item, index) => [
    index + 1, materialVideoFileName(item, index), cleanText(item.title),
    Number.isFinite(item.durationSeconds) ? item.durationSeconds : null,
    cleanText(item.spokenScript), cleanText(item.publishCopy), cleanText(item.id),
    cleanText(item.productId), cleanText(item.generationTaskId), isDownloadableVideo(item) ? '可下载' : '文件暂不可用',
    cleanText(item.fissionSourceVideoId),item.fissionSourceIndex??null,item.fissionVariant??null,
  ]) : results.map((title, index) => [index + 1, null, cleanText(title), null, null, null, null, null, null, '演示素材（无视频文件）']);
  const rows: Row[] = values.map(row => row.map((value): CellObject | null => value === null ? null : {
    value, type: typeof value === 'number' ? Number : String, wrap: true, alignVertical: 'top', height: 60,
  }));
  return writeExcelFile([header, ...rows], {
    sheet: '视频素材表', columns: [8, 36, 30, 14, 60, 60, 28, 28, 28, 20,28,14,14].map(width => ({ width })),
  }, { fontFamily: 'Calibri', fontSize: 11 }).toBlob();
}

type ZipOptions = {
  signal: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
};

class ArchiveTooLargeError extends Error {
  constructor() { super('视频总大小超过 256 MB，已停止打包，请逐条下载视频。'); }
}

async function readVideo(url: string, signal: AbortSignal, remaining: number): Promise<Uint8Array<ArrayBuffer>[]> {
  const timeout = new AbortController();
  const abort = () => timeout.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, { once: true });
  const timer = window.setTimeout(abort, 120_000);
  try {
    const response = await fetch(url, { signal: timeout.signal });
    if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}），请刷新素材链接后重试`);
    if (/json|text\/|xml/i.test(response.headers.get('content-type') ?? '')) throw new Error('下载链接返回的不是视频文件');
    if (Number(response.headers.get('content-length')) > remaining) throw new ArchiveTooLargeError();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    const accept = (bytes: Uint8Array<ArrayBuffer>) => {
      size += bytes.byteLength;
      if (size > remaining) throw new ArchiveTooLargeError();
      chunks.push(bytes);
    };
    if (response.body) {
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          accept(new Uint8Array(value));
        }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    } else {
      accept(new Uint8Array(await response.arrayBuffer()));
    }
    signal.throwIfAborted();
    const header = new Uint8Array(12);
    let offset = 0;
    for (const chunk of chunks) {
      const count = Math.min(chunk.byteLength, header.length - offset);
      header.set(chunk.subarray(0, count), offset);
      offset += count;
      if (offset === header.length) break;
    }
    if (size < 12 || header[4] !== 102 || header[5] !== 116 || header[6] !== 121 || header[7] !== 112) {
      throw new Error('文件为空或不是 MP4 视频，请重新生成或刷新素材后重试');
    }
    return chunks;
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.signal.aborted) throw new Error('视频下载超时，请稍后重试');
    throw error;
  } finally { timeout.abort(); window.clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

export async function createVideoZip(materials: VideoMaterial[], { signal, onProgress }: ZipOptions): Promise<{ blob: Blob; downloaded: number; failed: number }> {
  if (!materials.some(isDownloadableVideo)) throw new Error('暂无可下载的视频文件');
  const { Zip, ZipPassThrough, strToU8 } = await import('fflate');
  signal.throwIfAborted();
  const output: BlobPart[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((error, data) => {
    if (error) zipError = error;
    else output.push(new Uint8Array(data));
  });
  const append = (name: string, chunks: Uint8Array[]) => {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    chunks.forEach((chunk, index) => entry.push(chunk, index === chunks.length - 1));
    if (zipError) throw zipError;
  };
  const failures: string[] = [];
  let downloaded = 0;
  let totalBytes = 0;
  try {
    for (let index = 0; index < materials.length; index++) {
      signal.throwIfAborted();
      const item = materials[index];
      onProgress?.(index, materials.length);
      if (!isDownloadableVideo(item)) {
        failures.push(`${materialVideoFileName(item, index)}：文件暂不可用`);
      } else {
        try {
          const chunks = await readVideo(item.sourceUrl!, signal, MAX_VIDEO_ZIP_BYTES - totalBytes);
          append(materialVideoFileName(item, index), chunks);
          totalBytes += chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
          downloaded++;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof ArchiveTooLargeError || zipError) throw error;
          failures.push(`${materialVideoFileName(item, index)}：${error instanceof Error ? error.message : '下载失败，请重试'}`);
        }
      }
      onProgress?.(index + 1, materials.length);
    }
    if (!downloaded) throw new Error(`未能下载任何视频，请刷新素材后重试。${failures[0] ?? ''}`);
    if (failures.length) append('下载失败清单.txt', [strToU8(`成功下载 ${downloaded} 条，失败 ${failures.length} 条。请在平台逐条重试：\r\n${failures.join('\r\n')}`)]);
    signal.throwIfAborted();
    zip.end();
    if (zipError) throw zipError;
    return { blob: new Blob(output, { type: 'application/zip' }), downloaded, failed: failures.length };
  } finally { zip.terminate(); }
}
