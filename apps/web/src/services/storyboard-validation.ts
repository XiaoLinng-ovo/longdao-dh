export type StoryboardTextField = 'voiceover' | 'subtitle';
export type ReadingConstraint = { field: StoryboardTextField; unit: 'characters' | 'words'; counting: 'codepoints-no-whitespace' | 'utf16' | 'words'; limit: number; recommended?: number };
export type StoryboardIssue = { code: string; variantIndex: number; shotIndex: number; field: StoryboardTextField | 'durationSeconds'; actual?: number; limit?: number; message: string };
export type StoryboardValidation = {
  constraints: Array<{ variantIndex: number; shotIndex: number; durationSeconds: number; policyVersion: string; fields: ReadingConstraint[] }>;
  issues: StoryboardIssue[];
};
export type StoryboardSaveResult = { validation?: StoryboardValidation; readiness?: string };

export function countStoryboardText(value: string, counting: ReadingConstraint['counting']) {
  if (counting === 'utf16') return value.length;
  if (counting === 'words') return value.trim().split(/\s+/u).filter(Boolean).length;
  return Array.from(value.replace(/\s/gu, '')).length;
}

export function validateStoryboardText(bundle: { variants?: Array<{ shots?: Array<{ voiceover?: string; subtitle?: string }> }>; shots?: Array<{ voiceover?: string; subtitle?: string }> } | null, validation?: StoryboardValidation): StoryboardIssue[] {
  if (!bundle || !validation) return [];
  const variants = bundle.variants ?? [bundle];
  const issues = validation.issues.filter(issue => issue.code !== 'SHOT_TEXT_OVER_BUDGET');
  for (const shot of validation.constraints) for (const rule of shot.fields) {
    const value = variants[shot.variantIndex]?.shots?.[shot.shotIndex]?.[rule.field] ?? '';
    const actual = countStoryboardText(value, rule.counting);
    if (actual <= rule.limit) continue;
    const label = rule.field === 'voiceover' ? '口播' : '字幕', unit = rule.unit === 'words' ? '个单词' : '字';
    issues.push({ code: 'SHOT_TEXT_OVER_BUDGET', variantIndex: shot.variantIndex, shotIndex: shot.shotIndex, field: rule.field, actual, limit: rule.limit,
      message: `第 ${shot.shotIndex + 1} 个镜头的${label}有 ${actual} ${unit}，${shot.durationSeconds} 秒最多 ${rule.limit} ${unit}，超出 ${actual - rule.limit} ${unit}` });
  }
  return issues;
}
