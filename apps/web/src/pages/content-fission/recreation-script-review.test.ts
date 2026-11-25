import { describe, expect, it } from 'vitest';
import type { StoryboardDetail } from './FissionTasks';
import { recreationComparisonRows, recreationShotSummary } from './recreation-comparison';
import { recreationReviewText, recreationScriptReview, recreationVersionList } from './recreation-script-review';

const plan: StoryboardDetail = { title: '白色水杯', creativeConcept: '桌边场景', adaptationNotes: 'SECRET_ADAPTATION',
  shots: [{ durationSeconds: 2, visual: '桌上水杯', voiceover: 'red cup', subtitle: '500ml', videoPrompt: 'SECRET_PROMPT', analysis: 'SECRET_ANALYSIS' },
    { durationSeconds: 3, visual: '杯身细节', voiceover: 'daily use', subtitle: '日常用杯' }],
};
describe('全版本脚本核对', () => {
  it('按完整字段归组，覆盖非相邻版本和不同标题，不修改原数据或包含内部信息', () => {
    const variants = [plan, { ...plan, shots: [{ durationSeconds: 5, visual: '新画面', voiceover: '新口播', subtitle: '新字幕' }] },
      { ...plan, title: '第三版', variants: [{ title: 'SECRET_NESTED' }] }, { ...plan, title: '第四版' }];
    const before = structuredClone(variants);
    const review = recreationScriptReview(variants);
    expect(review.identical).toEqual(['完整口播', '完整画面', '字幕'].map(label => ({ label, versions: [0, 2, 3] })));
    expect(review.versions).toHaveLength(4);
    expect(review.versions.every(version => version.missing.length === 0)).toBe(true);
    expect(review.versions[0].shotSummary).toBe('2 镜头 · 5 秒');
    expect(JSON.stringify(review)).not.toContain('SECRET_');
    expect(variants).toEqual(before);
  });
  it('同一字段的不同相同组分开显示，不计算全组合数量', () => {
    const other = { ...plan, shots: [{ durationSeconds: 5, visual: '另一画面', voiceover: '另一口播', subtitle: '另一字幕' }] };
    const groups = recreationScriptReview([plan, other, plan, other, plan]).identical;
    expect(groups.filter(group => group.label === '完整口播')).toEqual([
      { label: '完整口播', versions: [0, 2, 4] }, { label: '完整口播', versions: [1, 3] },
    ]);
  });
  it('与逐对对照共用空白归一化规则', () => {
    const spaced = { ...plan, shots: plan.shots!.map(shot => ({ ...shot, voiceover: '  ' + shot.voiceover!.replace(' ', '\n   ') + '  ' })) };
    expect(recreationScriptReview([plan, spaced]).identical.find(group => group.label === '完整口播')?.versions).toEqual([0, 1]);
  });
  it.each([
    [{ voiceover: 'redcup' }, { voiceover: 'daily use' }],
    [{ voiceover: 'red cup!' }, { voiceover: 'daily use' }],
    [{ voiceover: 'red cup daily use' }],
    [{ voiceover: 'daily use' }, { voiceover: 'red cup' }],
  ].map(shots => ({ shots })))('保留标点、词边界、镜头边界和顺序：%j', ({ shots }) => {
    const other = { shots };
    expect(recreationScriptReview([plan, other]).identical.some(group => group.label === '完整口播')).toBe(false);
    expect(recreationComparisonRows(plan, other).find(row => row.label === '完整口播')?.status).toBe('文本不同');
  });
  it.each([{}, { shots: [] }, { shots: [{}] }, { shots: [{ voiceover: ' ' }] }])('空白不能组成文本相同组：%j', empty => {
    const review = recreationScriptReview([empty, empty]);
    expect(review.identical).toEqual([]);
    expect(review.versions[0].missing).toEqual(['完整口播', '完整画面', '字幕', '镜头时长']);
  });
  it('任一镜头缺字段即该版待补齐，但不抹去其他完整字段的相同组', () => {
    const partial = { ...plan, shots: [plan.shots![0], { ...plan.shots![1], voiceover: '', durationSeconds: undefined }] };
    const review = recreationScriptReview([plan, partial]);
    expect(review.versions[1].missing).toEqual(['完整口播', '镜头时长']);
    expect(review.identical.map(group => group.label)).toEqual(['完整画面', '字幕']);
  });
  it.each([undefined, 0, -1, NaN, Infinity])('无效时长不伪装为齐备：%s', durationSeconds => {
    expect(recreationScriptReview([{ shots: [{ ...plan.shots![0], durationSeconds }] }]).versions[0].missing).toEqual(['镜头时长']);
  });
  it('时长溢出视为待补齐，与对照摘要一致', () => {
    const shots = [{ ...plan.shots![0], durationSeconds: Number.MAX_VALUE }, { ...plan.shots![1], durationSeconds: Number.MAX_VALUE }];
    expect(recreationShotSummary(shots)).toBe('2 镜头 · 时长待补齐');
    expect(recreationScriptReview([{ shots }]).versions[0].missing).toEqual(['镜头时长']);
  });
  it('支持空或单版输入，无相同组时不宣称质量通过', () => {
    expect(recreationScriptReview([])).toEqual({ versions: [], identical: [] });
    const review = recreationScriptReview([plan]);
    expect(review.identical).toEqual([]);
    expect(recreationReviewText(review, ['第 1 版'], [])).toContain('未发现完整字段的文本相同组');
  });
  it('导出只含逐版摘要、策略标签与状态，不复制脚本正文或内部证据', () => {
    const review = recreationScriptReview([plan, plan, {}]);
    const content = recreationReviewText(review, ['第 1 版 · 结构借鉴', '第 2 版 · 开头变化', '第 3 版 · 表达变化'], ['脚本有未保存修改 · 对照为已有版本', '任务状态待同步']);
    expect(content.split('\n')[0]).toBe('全版本脚本核对');
    expect(content).toContain('完整口播文本相同：第 1、2 版');
    expect(content).toContain('第 3 版 · 表达变化 · 0 镜头 · 时长待补齐 · 待补齐：完整口播、完整画面、字幕、镜头时长');
    expect(content).toContain('任务状态待同步');
    expect(content).toContain('对照为已有版本');
    expect(content).toContain('不代表语义差异、事实审核或成片质量验收');
    expect(content).not.toMatch(/SECRET_|red cup|白色水杯/);
    expect(recreationVersionList([0, 2, 3])).toBe('第 1、3、4 版');
  });
});
