export type ProductSelectionDraft = {
  selectionMode: 'creator' | 'merchant';
  industry: string; category: string; subcategory: string; leafCategory: string;
  keyword: string; period: string; leaderboard: string; priceRange: string; page: number;
};

export type VideoMaterialsDraft = {
  view: 'library' | 'selected';
  platform: string; sort: 'rank' | 'views' | 'conversion'; keyword: string;
  favoriteOnly: boolean; safeOnly: boolean; highScoreOnly: boolean;
  period: string; creatorLevel: string; duration: string; showImportedLibrary: boolean;
  favorites: string[];
};

export const defaultProductSelectionDraft: ProductSelectionDraft = {
  selectionMode: 'creator', industry: '全部行业', category: '全部一级类目', subcategory: '全部二级类目',
  leafCategory: '全部三级类目', keyword: '', period: '近7天', leaderboard: 'rank', priceRange: '全部GMV', page: 1,
};
export const defaultVideoMaterialsDraft: VideoMaterialsDraft = {
  view: 'library', platform: '全部平台', sort: 'rank', keyword: '', favoriteOnly: false, safeOnly: false,
  highScoreOnly: false, period: '近30天', creatorLevel: '全部达人', duration: '全部时长', showImportedLibrary: true, favorites: [],
};

// Persist only known fields with the expected primitive types, never API results or transient media.
function restoreDraft<T extends object>(input: unknown, defaults: T): T | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const value = record[key];
    if (Array.isArray(fallback)) return [key, Array.isArray(value) ? value.filter(item => typeof item === 'string') : []];
    if (typeof fallback === 'number') return [key, typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback];
    return [key, typeof value === typeof fallback ? value : fallback];
  })) as T;
}

export function restoreProductSelectionDraft(input: unknown) {
  const draft = restoreDraft(input, defaultProductSelectionDraft);
  if (draft && draft.selectionMode !== 'merchant') draft.selectionMode = 'creator';
  return draft;
}

export function restoreVideoMaterialsDraft(input: unknown) {
  const draft = restoreDraft(input, defaultVideoMaterialsDraft);
  if (draft) {
    if (draft.view !== 'selected') draft.view = 'library';
    if (!['rank', 'views', 'conversion'].includes(draft.sort)) draft.sort = 'rank';
  }
  return draft;
}
