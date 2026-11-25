import type { RecreationStrategy } from '../../app/types';

export const recreationStrategyLabels: Record<RecreationStrategy, string> = {
  structure: '结构借鉴',
  scene: '场景变化',
  opening: '开头变化',
  expression: '表达变化',
};

export const recreationStrategyOptions = Object.keys(recreationStrategyLabels) as RecreationStrategy[];
