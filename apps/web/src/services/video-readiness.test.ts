import { describe, expect, it } from 'vitest';
import type { VideoMaterial } from '../features/workspace/types';
import { hasUnlinkedFissionSource, videoReadiness } from './video-readiness';
describe('videoReadiness', () => {
  it('keeps file readiness separate from ordinary fission product requirements', () => {
    const reference = { productId: '', ingestState: 'workspace_ready' } as VideoMaterial;
    expect(videoReadiness(reference).readyForFission).toBe(true);
    expect(hasUnlinkedFissionSource([reference])).toBe(true);
    expect(hasUnlinkedFissionSource([{ productId: 'p1' } as VideoMaterial])).toBe(false);
    expect(hasUnlinkedFissionSource([{ productId: ' ' } as VideoMaterial])).toBe(true);
  });
  it('never treats a shared preview as current-workspace ingestion', () => {
    const result = videoReadiness({ ingestState: 'shared_preview', previewUrl: '/media', assetId: 'foreign' } as VideoMaterial);
    expect(result).toMatchObject({ playable: true, readyForFission: false, label: '公共库可预览，待校验后使用' });
  });
  it('uses explicit server validation before legacy fields', () => {
    expect(videoReadiness({ ingestState: 'not_ready', assetId: 'stale' } as VideoMaterial).readyForFission).toBe(false);
    expect(videoReadiness({ ingestState: 'workspace_ready' } as VideoMaterial).readyForFission).toBe(true);
    expect(videoReadiness({ sourceUrl: 'https://douyin.com/video/1', downloadStatus: 'link_only' } as VideoMaterial).readyForFission).toBe(false);
  });
  it('distinguishes public preparation from owned generation inputs', () => {
    expect(videoReadiness({ ingestState: 'shared_ready', previewUrl: '/media' } as VideoMaterial)).toMatchObject({playable:true,readyForFission:false,label:'公共库已保存，可直接使用'});
    expect(videoReadiness({ ingestState: 'workspace_linked', assetId:'local' } as VideoMaterial)).toMatchObject({playable:true,readyForFission:true,label:'本空间已关联，可直接使用'});
  });
});
