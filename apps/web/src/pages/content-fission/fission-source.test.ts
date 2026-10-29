import { describe, expect, it } from 'vitest';
import { isGenerationSourceAvailable, sourceVideoMetadata } from './fission-source';
import type { VideoMaterial } from '../../features/workspace/types';

const material: VideoMaterial = { id: 'v1', productId: 'p-video', title: '来源视频', creatorName: '达人', platform: '抖音', views: 0, conversionRate: 0, durationSeconds: 0 };

describe('裂变源素材', () => {
  it('只提供分析所需元数据，不将外部链接当作视频文件', () => {
    expect(sourceVideoMetadata({ ...material, sourceUrl: 'https://www.douyin.com/video/123' })).toEqual({
      id: material.id, title: material.title, creatorName: material.creatorName, platform: material.platform,
      views: 0, conversionRate: 0, durationSeconds: 0,
    });
  });
  it('已入库的源素材无需审批即可生成，但外部链接不可生成', () => {
    const stored = { ...material, id: '11111111-1111-4111-8111-111111111111' };
    expect(isGenerationSourceAvailable(stored)).toBe(true);
    for (const reviewStatus of ['pending', 'approved', 'rejected'] as const) {
      expect(isGenerationSourceAvailable({ ...stored, reviewStatus })).toBe(true);
      expect(isGenerationSourceAvailable({ ...stored, reviewStatus, downloadStatus: 'link_only' })).toBe(false);
    }
    expect(isGenerationSourceAvailable(material)).toBe(false);
  });
  it('没有素材时不构造虚假输入', () => {
    expect(sourceVideoMetadata()).toBeUndefined();
    expect(isGenerationSourceAvailable()).toBe(false);
  });
});
