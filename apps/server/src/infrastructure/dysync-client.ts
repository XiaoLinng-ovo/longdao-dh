import { MAX_VIDEO_BYTES } from './video-ingest.js';

export type DysyncVideo = { id: string; awemeId: string; videoSavePath: string };

export function dysyncBaseUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('dysync 地址必须是本机服务根地址，例如 http://127.0.0.1:10101');
  }
  return url.origin;
}

async function readBounded(response: Response, maxBytes: number) {
  if (!response.ok || !response.body) throw new Error(`dysync 请求失败，HTTP ${response.status}`);
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body.cancel();
    throw new Error('dysync 返回内容超过大小限制');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('dysync 返回内容超过大小限制');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  if (!size) throw new Error('dysync 返回了空文件');
  const expected = response.headers.get('content-length');
  if (expected !== null && Number(expected) !== size) throw new Error('dysync 文件传输不完整');
  return Buffer.concat(chunks);
}

export function parseDysyncPage(payload: unknown): { videos: DysyncVideo[]; total: number; count: number } {
  const envelope = payload as { data?: { data?: unknown[]; total?: unknown } };
  const page = envelope?.data;
  if (!page || !Array.isArray(page.data) || !Number.isSafeInteger(page.total) || Number(page.total) < 0) {
    throw new Error('dysync 视频列表格式不匹配，请检查登录状态和服务版本');
  }
  const videos: DysyncVideo[] = [];
  for (const item of page.data) {
    if (!item || typeof item !== 'object') throw new Error('dysync 视频记录无效');
    const row = item as Record<string, unknown>;
    const id = row.id ?? row.Id;
    const awemeId = row.awemeId ?? row.AwemeId;
    const videoSavePath = row.videoSavePath ?? row.VideoSavePath;
    // Both IDs are C# strings. Never accept rounded JavaScript numbers as IDs.
    if (typeof id !== 'string' || !/^\d{1,25}$/.test(id) || typeof awemeId !== 'string' || !/^\d{10,25}$/.test(awemeId)) {
      throw new Error('dysync 视频 ID 必须是完整的数字字符串，不能用数值类型代替');
    }
    if (typeof videoSavePath !== 'string' || !videoSavePath.trim() || row.onlyImgOrOnlyMp3 === true || row.OnlyImgOrOnlyMp3 === true) continue;
    videos.push({ id, awemeId, videoSavePath });
  }
  return { videos, total: Number(page.total), count: page.data.length };
}

/** This adapter reads an explicitly configured local service, never its Douyin cookies. */
export function createDysyncClient(baseUrl: string, token?: string, fetchImpl: typeof fetch = fetch) {
  const base = dysyncBaseUrl(baseUrl);
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  return {
    async list(): Promise<DysyncVideo[]> {
      const videos = new Map<string, DysyncVideo>();
      let observed = 0;
      for (let pageIndex = 1; pageIndex <= 10000; pageIndex++) {
        const response = await fetchImpl(`${base}/api/Video/paged`, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' },
          body: JSON.stringify({ pageIndex, pageSize: 100 }), redirect: 'error', signal: AbortSignal.timeout(30000),
        });
        const page = parseDysyncPage(JSON.parse((await readBounded(response, 16 * 1024 * 1024)).toString('utf8')));
        const previous = videos.size;
        for (const video of page.videos) videos.set(video.id, video);
        observed += page.count;
        if (observed >= page.total) return [...videos.values()];
        if (!page.count || (page.videos.length && previous === videos.size)) throw new Error('dysync 分页没有推进，请暂停同步后重试');
      }
      throw new Error('dysync 记录超过扫描上限，请缩小同步范围');
    },
    async download(video: DysyncVideo): Promise<Buffer> {
      if (!/^\d{1,25}$/.test(video.id)) throw new Error('dysync 内部视频 ID 无效');
      const response = await fetchImpl(`${base}/api/Video/play/${video.id}`, {
        headers: { ...headers, 'Accept-Encoding': 'identity' }, redirect: 'error', signal: AbortSignal.timeout(120000),
      });
      if (/text\/|application\/(json|.*mpegurl)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        throw new Error('dysync 未返回视频文件，可能尚未下载完成或文件已丢失');
      }
      return readBounded(response, MAX_VIDEO_BYTES);
    },
  };
}
