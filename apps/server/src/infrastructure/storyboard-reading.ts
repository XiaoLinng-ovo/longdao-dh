import { contentBudget, textUnits } from './original-adaptation.js';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';

type Field = 'voiceover' | 'subtitle';
type Constraint = { field: Field; unit: 'characters' | 'words'; counting: 'codepoints-no-whitespace' | 'utf16' | 'words'; limit: number; recommended?: number };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Return effective constraints, not another client-side copy of the policy rates. */
export function storyboardReadingValidation(output: unknown, settings?: unknown) {
  const plans = record(output) ? Array.isArray(output.variants) ? output.variants : [output] : [];
  const constraints: Array<{ variantIndex: number; shotIndex: number; durationSeconds: number; policyVersion: string; fields: Constraint[] }> = [];
  const issues: Array<{ code: string; variantIndex: number; shotIndex: number; field: Field | 'durationSeconds'; actual?: number; limit?: number; message: string }> = [];
  for (const [variantIndex, plan] of plans.entries()) {
    if (!record(plan) || !Array.isArray(plan.shots)) continue;
    for (const [shotIndex, shot] of plan.shots.entries()) {
      if (!record(shot)) continue;
      const seconds = typeof shot.durationSeconds === 'string' && /^\d+$/.test(shot.durationSeconds.trim()) ? Number(shot.durationSeconds) : shot.durationSeconds;
      if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > MAX_SUPPORTED_VIDEO_CLIP_SECONDS) {
        issues.push({ code: 'SHOT_DURATION_INVALID', variantIndex, shotIndex, field: 'durationSeconds', message: `第 ${shotIndex + 1} 个镜头的时长须为 1 至 ${MAX_SUPPORTED_VIDEO_CLIP_SECONDS} 秒整数，具体档位以视频模型能力为准` });
        continue;
      }
      const budget = contentBudget(seconds, settings), adapted = plan.adaptation !== undefined, english = budget.language === 'en-US';
      const fields: Constraint[] = adapted
        ? (['voiceover', 'subtitle'] as const).map(field => ({ field, unit: budget.textUnit as Constraint['unit'], counting: english ? 'words' : 'codepoints-no-whitespace', limit: Math.floor(seconds * budget.textHardUnitsPerSecond), recommended: budget.speechSoftLimit }))
        : english ? [{ field: 'voiceover', unit: 'words', counting: 'words', limit: seconds * 3 }, { field: 'voiceover', unit: 'characters', counting: 'utf16', limit: seconds * 18 }]
        : [{ field: 'voiceover', unit: 'characters', counting: 'utf16', limit: seconds * 6 }];
      constraints.push({ variantIndex, shotIndex, durationSeconds: seconds, policyVersion: adapted ? `adaptation-v${budget.strategyVersion}` : 'legacy-v1', fields });
      for (const constraint of fields) {
        const value = typeof shot[constraint.field] === 'string' ? shot[constraint.field] as string : '';
        const actual = constraint.counting === 'utf16' ? value.length : textUnits(value, constraint.counting === 'words' ? 'en-US' : 'zh-CN');
        const label = constraint.field === 'voiceover' ? '口播' : '字幕', unit = constraint.unit === 'words' ? '个单词' : '字';
        if (actual > constraint.limit) issues.push({ code: 'SHOT_TEXT_OVER_BUDGET', variantIndex, shotIndex, field: constraint.field, actual, limit: constraint.limit,
          message: `第 ${shotIndex + 1} 个镜头的${label}有 ${actual} ${unit}，超出阅读预算；${seconds} 秒最多 ${constraint.limit} ${unit}，请精简${label}或调整成片时长后重新创作` });
      }
    }
  }
  return { constraints, issues };
}
