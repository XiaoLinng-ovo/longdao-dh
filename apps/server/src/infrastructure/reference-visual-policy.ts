import { referenceAnalysisPolicy, validateReferenceMedia } from './reference-analysis-policy.js';

export const referenceVisualPolicyVersion = 1;
export type VisualWindow = { key: string; start: number; end: number; inputStart: number; inputEnd: number; timestamps: number[] };

// Short consecutive groups support local change observations, not continuous-motion claims.
export function planReferenceVisuals(duration: number): VisualWindow[] {
  validateReferenceMedia(duration, 1);
  const windows: VisualWindow[] = [];
  for (let start = 0; start < duration; start += referenceAnalysisPolicy.visualWindowTargetSeconds) {
    const end = Math.min(duration, start + referenceAnalysisPolicy.visualWindowTargetSeconds);
    const length = end - start;
    const offsets = length < 3 ? [0, length / 3, length * 2 / 3] :
      [0, .4, .8, length / 2 - .4, length / 2, length / 2 + .4, length - 1.2, length - .8, length - .4];
    const timestamps = [...new Set(offsets.map(offset => Math.round((start + Math.max(0, offset)) * 1000) / 1000))]
      .filter(time => time < end).sort((a,b) => a-b);
    windows.push({ key: 'visual-'+windows.length, start, end, inputStart:start, inputEnd:end, timestamps });
  }
  return windows;
}
