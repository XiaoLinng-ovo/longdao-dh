import type { VideoMaterial } from '../features/workspace/types';

export const missingFissionProductMessage = '所选素材未关联商品，请返回选品页选择对应商品和关联素材，或改用复刻流程';

export function hasUnlinkedFissionSource(videos: VideoMaterial[]) {
  return videos.some(video => !video.productId?.trim());
}

export function videoReadiness(video: VideoMaterial) {
  const readyForFission = video.ingestState
    ? video.ingestState === 'workspace_ready' || video.ingestState === 'workspace_linked'
    : Boolean(video.assetId && (video.previewUrl || video.downloadStatus !== 'link_only'));
  const playable = Boolean(video.previewUrl) || readyForFission;
  return { readyForFission, playable, label: video.ingestState === 'workspace_linked' ? '本空间已关联，可直接使用'
    : video.ingestState === 'shared_ready' ? '公共库已保存，可直接使用'
      : readyForFission ? '已入库，可播放'
        : playable ? '公共库可预览，待校验后使用' : '原视频未保存，需要下载' };
}
