import type { OriginalShot, ProductBrief } from './original-plan.js';
import type { OriginalProductionDraft } from './original-production-plan.js';

/** Schema example only: generation must design the scene for the actual product. */
export function originalProductionExample(shots: OriginalShot[], brief: ProductBrief): OriginalProductionDraft {
  let cursor = 0;
  const beats = shots.flatMap(shot => {
    let remaining = shot.durationSeconds;
    const parts = [];
    while (remaining > 0) {
      const seconds = remaining === 4 ? 2 : Math.min(3, remaining);
      const startSeconds = cursor;
      cursor += seconds; remaining -= seconds;
      parts.push({ id: 'b' + startSeconds, range: { startSeconds, endSeconds: cursor }, environmentId: 'e1', characterIds: [],
        visual: '当前商品画面', action: '具体演示动作及景别推进',
        openingState: '承接前段位置及持物状态', endingState: '动作后可见状态',
        factIds: shot.factIds, camera: { framing: 'close-up' as const, movement: 'track' as const, target: brief.name } });
    }
    return parts;
  });
  return {
    creativeBible: { globalVisualAnchor: '按商品设计统一环境、固定道具布局与自然光方向',
      environments: [{ id: 'e1', layout: '主体、道具及光源固定位置', lightSources: [{ kind: 'daylight', position: '左侧窗户', direction: '左向右' }] }], characters: [] },
    storyTimeline: { beats, sellingPointCoverage: [...new Set(shots.flatMap(shot => shot.factIds))].map(factId => ({ factId,
      beatIds: beats.filter(beat => beat.factIds.includes(factId)).map(beat => beat.id), demonstrationAction: '适合该商品的具体演示动作', expectedVisibleEvidence: '能在画面中观察到的已确认商品细节' })) },
    continuityContracts: shots.slice(1).map(() => ({})),
  };
}

