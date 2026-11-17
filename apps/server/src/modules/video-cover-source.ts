const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_TIMEOUT_MS = 10_000;
const APPROVED_IMAGE_HOSTS = [
  'douyin.com',
  'douyinpic.com',
  'douyinstatic.com',
  'douyincdn.com',
  'byteimg.com',
  'bytecdn.cn',
  'bytedance.com',
  'ecombdimg.com',
] as const;

export type CoverImage = {
  bytes: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
};

export class CoverSourceError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string) {
    super(message);
    this.name = 'CoverSourceError';
  }
}

function approvedHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return APPROVED_IMAGE_HOSTS.some((root) => host === root || host.endsWith('.' + root));
}

export function approvedCoverUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !approvedHost(url.hostname)) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

export function detectCoverImage(bytes: Uint8Array): Omit<CoverImage, 'bytes'> | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { mimeType: 'image/png', extension: 'png' };
  }
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF'
    && Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', extension: 'webp' };
  }
  return undefined;
}

/** Fetches only a bounded, validated image from an approved Douyin/ByteDance image host. */
export async function fetchCoverSource(raw: string, fetchImpl: typeof fetch = fetch, redirects = 0,
  signal = AbortSignal.timeout(COVER_TIMEOUT_MS)): Promise<CoverImage> {
  const url = approvedCoverUrl(raw);
  if (!url) throw new Error('COVER_URL_NOT_ALLOWED');
  if (redirects > 5) throw new Error('COVER_REDIRECT_LIMIT');
  const expires = Number(url.searchParams.get('x-expires'));
  if (expires > 0 && Number.isFinite(expires) && expires * 1000 <= Date.now()) {
    throw new CoverSourceError('COVER_SOURCE_EXPIRED', 409, '封面链接已过期，请重新采集该素材以刷新封面，或补传已获授权的原视频');
  }
  const response = await fetchImpl(url, {
    redirect: 'manual',
    signal,
    headers: {
      Accept: 'image/avif,image/webp,image/apng,image/jpeg,image/png,image/*;q=0.8',
      Referer: 'https://www.douyin.com/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
    },
  });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    const location = response.headers.get('location');
    const target = location ? new URL(location, url).href : '';
    if (!approvedCoverUrl(target)) throw new Error('COVER_REDIRECT_NOT_ALLOWED');
    return fetchCoverSource(target, fetchImpl, redirects + 1, signal);
  }
  if (response.url && !approvedCoverUrl(response.url)) throw new Error('COVER_REDIRECT_NOT_ALLOWED');
  if ([401, 403, 404, 410].includes(response.status)) {
    await response.body?.cancel();
    throw new CoverSourceError('COVER_SOURCE_REJECTED', 409, '源平台封面已失效或拒绝访问，请重新采集该素材或补传已获授权的原视频');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`COVER_SOURCE_HTTP_${response.status}`);
  }
  const declaredSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > MAX_COVER_BYTES) {
    await response.body?.cancel();
    throw new Error('COVER_SOURCE_TOO_LARGE');
  }
  if (!response.body) throw new Error('COVER_SOURCE_EMPTY');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_COVER_BYTES) { await reader.cancel(); throw new Error('COVER_SOURCE_TOO_LARGE'); }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new Error('COVER_SOURCE_EMPTY');
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size);
  const image = detectCoverImage(bytes);
  if (!image) throw new Error('COVER_SOURCE_NOT_IMAGE');
  return { bytes, ...image };
}
