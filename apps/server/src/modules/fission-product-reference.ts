import { createHash } from 'node:crypto';
import type { ProductBrief } from '../infrastructure/original-plan.js';
import { downloadPublicImage } from '../infrastructure/video-ingest.js';
import { approvedCoverUrl, detectCoverImage, fetchCoverSource } from './video-cover-source.js';

export const productReferenceMissing = '商品主图不可用，请上传真实商品参考图';

export function productMainImageUrl(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const input = value.trim();
  try {
    const url = new URL(input.startsWith('//') ? `https:${input}` : input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) return undefined;
    url.hash = '';
    return url.href;
  } catch { return undefined; }
}

export function productBriefView(title: string, metadata: Record<string, unknown> | null) {
  const stored = metadata?.fissionProductBrief as Partial<ProductBrief> | undefined;
  const imageAssetIds = Array.isArray(stored?.imageAssetIds) ? stored.imageAssetIds : [];
  const mainImageUrl = productMainImageUrl(metadata?.imageUrl);
  const rawRevision = typeof stored?.revision === 'string' ? stored.revision : undefined;
  // Only the selected source affects approvals and reusable script versions.
  const revision = rawRevision && !imageAssetIds.length
    ? createHash('sha256').update(JSON.stringify([rawRevision, mainImageUrl ?? null])).digest('hex')
    : rawRevision;
  return {
    name: stored?.name ?? title, facts: stored?.facts ?? [], appearance: stored?.appearance ?? '',
    prohibitedClaims: stored?.prohibitedClaims ?? '', imageAssetIds, revision, hasMainImage: Boolean(mainImageUrl),
    mainImageVersion: mainImageUrl ? createHash('sha256').update(mainImageUrl).digest('hex') : undefined,
  };
}

export async function downloadProductMainImage(url: string) {
  // Trusted platform CDNs use the existing image channel; all other hosts retain pinned public-DNS validation.
  return approvedCoverUrl(url) ? (await fetchCoverSource(url)).bytes : downloadPublicImage(url);
}

export async function readMainProductImage(value: unknown, download = downloadProductMainImage) {
  const url = productMainImageUrl(value);
  if (url) {
    try {
      const bytes = await download(url);
      const format = detectCoverImage(bytes);
      if (format) return { bytes, mimeType: format.mimeType };
    } catch { /* Do not expose source URLs or network internals. */ }
  }
  throw new Error(productReferenceMissing);
}

export async function resolveProductReferenceImages(
  imageAssetIds: string[], mainImage: unknown,
  readUploads: (ids: string[]) => Promise<{ bytes: Buffer; mimeType: string }[]>,
  readMain = readMainProductImage,
) {
  return imageAssetIds.length ? readUploads(imageAssetIds) : [await readMain(mainImage)];
}
