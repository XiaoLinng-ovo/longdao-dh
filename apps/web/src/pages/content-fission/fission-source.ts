import type { VideoMaterial } from '../../features/workspace/types';

export function sourceVideoMetadata(material?: VideoMaterial) {
  if (!material) return undefined;
  return { id: material.id, title: material.title, creatorName: material.creatorName,
    platform: material.platform, views: material.views, conversionRate: material.conversionRate,
    durationSeconds: material.durationSeconds };
}

export function isGenerationSourceAvailable(material?: VideoMaterial): boolean {
  return Boolean(material && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(material.id)
    && material.downloadStatus !== 'link_only');
}

export function isAnalysisSourceAvailable(material?: VideoMaterial): boolean {
  return Boolean(material?.assetId && material.downloadStatus !== 'link_only');
}
