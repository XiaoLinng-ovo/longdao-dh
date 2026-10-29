import type { Product, VideoMaterial } from '../features/workspace/types';

/**
 * The selection service and the imported 巨量百应 manifest use different
 * representations for the same product (for example `123` and
 * `buyin-product-123`). Keep the comparison in one place so a material can
 * never leak into another product's selection just because its source ID has
 * a prefix or is embedded in a URL.
 */
export function normalizeProductId(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';

  const prefixed = raw.match(/^buyin-product[-_:](.+)$/i);
  if (prefixed?.[1]) return prefixed[1].trim();
  return raw;
}

function productIdCandidates(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  const raw = String(value).trim();
  if (!raw) return [];

  const candidates = new Set<string>();
  const add = (candidate: unknown) => {
    const normalized = normalizeProductId(candidate);
    if (normalized) candidates.add(normalized);
  };

  add(raw);
  if (!/^https?:\/\//i.test(raw)) return [...candidates];
  try {
    const url = new URL(raw);
    for (const params of [url.searchParams, new URLSearchParams(url.hash.split('?')[1] ?? '')]) {
      for (const key of ['id', 'gid', 'productId', 'product_id']) add(params.get(key));
    }
  } catch {
    // The value can be an opaque platform ID rather than a URL.
  }

  return [...candidates];
}

export function productIdsMatch(left: unknown, right: unknown): boolean {
  const leftCandidates = productIdCandidates(left);
  const rightCandidates = new Set(productIdCandidates(right));
  return leftCandidates.some((candidate) => rightCandidates.has(candidate));
}

export function videoMatchesSelectedProducts(video: Pick<VideoMaterial, 'productId' | 'productUrl' | 'matchedProductIds'>, selectedProductIds: string[]): boolean {
  if (video.matchedProductIds) return video.matchedProductIds.some((id) => selectedProductIds.includes(id));
  const selected = new Set(selectedProductIds.flatMap(productIdCandidates));
  return [video.productId, video.productUrl].flatMap(productIdCandidates).some((id) => selected.has(id));
}

export function filterVideosBySelectedProducts(videos: VideoMaterial[], selectedProductIds: string[]): VideoMaterial[] {
  if (!selectedProductIds.length) return videos;
  return videos.filter((video) => videoMatchesSelectedProducts(video, selectedProductIds));
}

/** Kept for callers that already have the selected product records available. */
export function productMatchesVideo(product: Pick<Product, 'id'>, video: Pick<VideoMaterial, 'productId' | 'productUrl'>): boolean {
  return videoMatchesSelectedProducts(video, [product.id]);
}

export interface SelectionVideoContext {
  selectedId: string;
  productId: string;
  externalId: string | null;
  title: string;
  categoryPath: string[];
  sourceProductId: string | null;
  productUrl: string | null;
  allowTitleMatch: boolean;
}

/** Explicit IDs/URLs are authoritative. Same-title/category results remain labelled candidates. */
export function associateVideosWithSelection(videos: readonly VideoMaterial[], contexts: SelectionVideoContext[], library: readonly VideoMaterial[] = videos): VideoMaterial[] {
  const identitiesByTitle = new Map<string, Set<string>>();
  for (const video of library) {
    if (!video.productName) continue;
    const identities = identitiesByTitle.get(video.productName) ?? new Set<string>();
    identities.add(normalizeProductId(video.productId) || video.productUrl || video.id);
    identitiesByTitle.set(video.productName, identities);
  }
  const contextsByIdentity = new Map<string, SelectionVideoContext[]>();
  const candidatesByTitle = new Map<string, SelectionVideoContext[]>();
  for (const product of contexts) {
    for (const id of [product.selectedId, product.productId, product.externalId, product.sourceProductId, product.productUrl].flatMap(productIdCandidates)) {
      const products = contextsByIdentity.get(id) ?? [];
      if (!products.includes(product)) products.push(product);
      contextsByIdentity.set(id, products);
    }
    if (!product.sourceProductId && !product.productUrl && product.allowTitleMatch) {
      const products = candidatesByTitle.get(product.title) ?? [];
      products.push(product);
      candidatesByTitle.set(product.title, products);
    }
  }
  return videos.flatMap((video) => {
    const explicit = [...new Set([video.productId, video.productUrl].flatMap(productIdCandidates)
      .flatMap((id) => contextsByIdentity.get(id) ?? []))];
    // Never downgrade conflicting known source identities to a title guess.
    const candidates = explicit.length || !video.productName || identitiesByTitle.get(video.productName)?.size !== 1 ? [] :
      (candidatesByTitle.get(video.productName) ?? []).filter((product) =>
        Boolean(product.categoryPath[0]) && product.categoryPath[0] === video.categoryPath?.split(/\s*(?:>|\/|→)\s*/u)[0],
      );
    const matched = explicit.length ? explicit : candidates;
    if (!matched.length) return [];
    return [{ ...video, matchedProductIds: matched.map((product) => product.selectedId),
      matchBasis: explicit.length ? 'product_id' as const : 'exact_title_category' as const }];
  });
}
