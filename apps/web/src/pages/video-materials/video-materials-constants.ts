export const VIDEO_PLATFORMS = ['全部平台', '抖音', '小红书', '快手'] as const;
export const VIDEO_SORT_OPTIONS = [
  ['rank', '综合排序'],
  ['views', '播放量排序'],
  ['conversion', '转化率排序'],
] as const;
export const VIDEO_PERIODS = ['近7天', '近30天', '全部周期'] as const;
export const CREATOR_LEVELS = ['全部达人', '头部达人', '腰部达人', '素人博主'] as const;
export const VIDEO_DURATIONS = ['全部时长', '15秒以内', '15-30秒', '30-60秒', '60秒以上'] as const;

export function formatDuration(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
