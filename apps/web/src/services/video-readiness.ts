import type { VideoMaterial } from '../features/workspace/types';

export const missingFissionProductMessage = '所选素材未关联商品，请返回选品页选择对应商品和关联素材，或改用复刻流程';

export function hasUnlinkedFissionSource(videos: VideoMaterial[]) {
  return videos.some(video => !video.productId?.trim());
}

export function videoReadiness(video: VideoMaterial) {
  const readyForFission = video.ingestState
    ? video.ingestState === 'workspace_ready'
    : Boolean(video.assetId && (video.previewUrl || video.downloadStatus !== 'link_only'));
  const playable = Boolean(video.previewUrl) || readyForFission;
  return { readyForFission, playable, label: readyForFission ? '已入库，可播放'
    : playable ? '可预览，当前空间未入库' : '仅有原视频链接，未下载' };
}
