import type { StoryboardDetail, StoryboardShot } from './FissionTasks';

export type ComparisonRow = { label: string; left: string[]; right: string[]; status: '文本相同' | '文本不同' | '待补齐' };
const text = (value: string | undefined) => value?.trim() ?? '';
const normalized = (values: string[]) => values.map(value => value.replace(/\s+/gu, ' ').trim());
export const recreationShotText = (plan: StoryboardDetail, field: 'visual' | 'voiceover' | 'subtitle', opening = false) =>
  (opening ? (plan.shots ?? []).slice(0, 1) : plan.shots ?? []).map(shot => text(shot[field]));
export const recreationTextKey = (values: string[]) => !values.length || values.some(value => !value.trim()) ? null : JSON.stringify(normalized(values));

export function recreationComparisonRows(left: StoryboardDetail, right: StoryboardDetail): ComparisonRow[] {
  const shotText = recreationShotText;
  const fields: Array<[string, string[], string[]]> = [
    ['脚本标题', [text(left.title)], [text(right.title)]],
    ['创意', [text(left.creativeConcept)], [text(right.creativeConcept)]],
    ['开场画面', shotText(left, 'visual', true), shotText(right, 'visual', true)],
    ['开场口播', shotText(left, 'voiceover', true), shotText(right, 'voiceover', true)],
    ['完整画面', shotText(left, 'visual'), shotText(right, 'visual')],
    ['完整口播', shotText(left, 'voiceover'), shotText(right, 'voiceover')],
    ['字幕', shotText(left, 'subtitle'), shotText(right, 'subtitle')],
  ];
  return fields.map(([label, a, b]) => {
    const aKey = recreationTextKey(a), bKey = recreationTextKey(b);
    return { label, left: a, right: b, status: aKey === null || bKey === null ? '待补齐' : aKey === bKey ? '文本相同' : '文本不同' };
  });
}

export function recreationDurationSeconds(shots: StoryboardShot[] = []) {
  const complete = shots.length > 0 && shots.every(shot => typeof shot.durationSeconds === 'number' && Number.isFinite(shot.durationSeconds) && shot.durationSeconds > 0);
  if (!complete) return null;
  const total = shots.reduce((sum, shot) => sum + shot.durationSeconds!, 0);
  return Number.isFinite(total) ? total : null;
}

export function recreationShotSummary(shots: StoryboardShot[] = []) {
  const total = recreationDurationSeconds(shots);
  const duration = total === null ? '时长待补齐' : Number(total.toFixed(2)) + ' 秒';
  return shots.length + ' 镜头 · ' + duration;
}

export function recreationComparisonText(rows: ComparisonRow[], leftLabel: string, rightLabel: string, notes: string[]) {
  return ['版本对照', '核对范围：已有脚本文字；不代表语义差异或成片质量验收。', ...notes,
    ...rows.flatMap(row => ['', row.label + ' · ' + row.status, leftLabel,
      ...row.left.map((value, index) => (row.left.length > 1 ? '镜头 ' + (index + 1) + '：' : '') + (value || '未填写')),
      ...(row.left.length ? [] : ['未填写']), rightLabel,
      ...row.right.map((value, index) => (row.right.length > 1 ? '镜头 ' + (index + 1) + '：' : '') + (value || '未填写')),
      ...(row.right.length ? [] : ['未填写'])]),
  ].join('\n');
}
