type Detail = Record<string, any>;

export function videoIdFromUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !/(^|\.)douyin\.com$/i.test(url.hostname) || url.username || url.password) return;
    return url.pathname.match(/\/video\/(\d+)(?:\/|$)/)?.[1]
      ?? [url.searchParams.get('modal_id'), url.searchParams.get('aweme_id')].find(id => id && /^\d+$/.test(id)) ?? undefined;
  } catch { return; }
}

export function progressiveMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    if (/\/dash(?:\/|$)|\.(?:m3u8|mpd)(?:$|[?])/i.test(url.pathname)) return;
    return url.href;
  } catch { return; }
}

export function mediaFromDetail(detail: Detail | null | undefined, expectedId: string): string | undefined {
  if (!detail || String(detail.awemeId ?? detail.aweme_id ?? '') !== expectedId || detail.images?.length) return;
  const video = detail.video;
  if (!video) return;
  const urls = (item: Detail): unknown[] => [item.playApi,
    ...(Array.isArray(item.playAddr) ? item.playAddr.map((a: Detail) => a.url) : item.playAddr?.urlList ?? []),
    ...(item.play_addr?.url_list ?? [])];
  const rates = [...(video.bitRateList ?? video.bit_rate ?? [])].sort((a, b) => (b.qualityType ?? b.quality_type ?? 0) - (a.qualityType ?? a.quality_type ?? 0));
  for (const rate of [...rates, video]) for (const candidate of urls(rate)) {
    const url = progressiveMediaUrl(candidate);
    if (url) return url;
  }
}
