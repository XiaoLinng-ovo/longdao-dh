import type { OriginalShot, ProductBrief } from './original-plan.js';
import type { OriginalProductionDraft } from './original-production-plan.js';

/** Schema example only: generation must design the scene for the actual product. */
export function originalProductionExample(shots: OriginalShot[], brief: ProductBrief, dynamic = false): OriginalProductionDraft {
  let cursor = 0;
  const beats = shots.flatMap(shot => {
    const startSeconds = cursor;
    cursor += shot.durationSeconds;
    const count = dynamic ? Math.ceil(shot.durationSeconds / 3) + 1 : 1;
    return Array.from({length: count}, (_, index) => ({ id: 'b' + startSeconds + (dynamic ? '-' + index : ''), range: {
      startSeconds: startSeconds + shot.durationSeconds * index / count, endSeconds: startSeconds + shot.durationSeconds * (index + 1) / count }, environmentId: 'e1', characterIds: [],
      visual: '当前商品画面', action: dynamic ? '第'+(index+1)+'步：承接上一动作，呈现新的操作或商品细节' : '按用户创作要求设计展示方式、动作与节奏',
      openingState: '承接前段位置及持物状态', endingState: '动作后可见状态',
      factIds: shot.factIds, camera: { framing: dynamic && index % 2 ? 'close-up' as const : 'medium' as const,
        movement: dynamic ? 'push-in' as const : 'static' as const, target: brief.name } }));
  });
  return {
    creativeBible: { globalVisualAnchor: '按用户创作要求和商品设计场景关系、道具布局与光线',
      environments: [{ id: 'e1', layout: '主体、道具及光源固定位置', lightSources: [{ kind: 'daylight', position: '左侧窗户', direction: '左向右' }] }], characters: [] },
    storyTimeline: { beats, sellingPointCoverage: [...new Set(shots.flatMap(shot => shot.factIds))].map(factId => ({ factId,
      beatIds: beats.filter(beat => beat.factIds.includes(factId)).map(beat => beat.id), demonstrationAction: '适合该商品的具体演示动作', expectedVisibleEvidence: '能在画面中观察到的已确认商品细节' })) },
    continuityContracts: shots.slice(1).map(() => ({})),
  };
}
