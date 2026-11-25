import { describe, expect, it } from 'vitest';
import type { StoryboardDetail } from './FissionTasks';
import { recreationComparisonRows, recreationComparisonText, recreationShotSummary } from './recreation-comparison';

const plan: StoryboardDetail = { title: '桌边水杯', creativeConcept: '办公桌场景', adaptationNotes: 'SECRET_ADAPTATION',
  shots: [{ durationSeconds: 2, visual: '杯子放在桌上', voiceover: '五百毫升', subtitle: '500ml', analysis: 'SECRET_ANALYSIS', videoPrompt: 'SECRET_PROMPT' },
    { durationSeconds: 3, visual: '杯身细节', voiceover: '日常补水', subtitle: '日常用杯' }],
};
describe('复刻版本文字对照', () => {
  it('白名单提取完整镜头，区分首镜头和后续变化，不修改原脚本', () => {
    const before = structuredClone(plan);
    const other = { ...plan, shots: [plan.shots![0], { ...plan.shots![1], visual: '厨房场景', voiceover: '另一句口播' }] };
    const rows = recreationComparisonRows(plan, other);
    expect(rows.find(row => row.label === '开场口播')?.status).toBe('文本相同');
    expect(rows.find(row => row.label === '完整口播')).toMatchObject({ status: '文本不同', left: ['五百毫升', '日常补水'], right: ['五百毫升', '另一句口播'] });
    expect(rows.find(row => row.label === '完整画面')?.status).toBe('文本不同');
    expect(rows).toHaveLength(7);
    expect(JSON.stringify(rows)).not.toContain('SECRET_');
    expect(plan).toEqual(before);
  });
  it('不因标题不同而将相同口播标为不同', () => {
    const rows = recreationComparisonRows(plan, { ...plan, title: '另一版标题' });
    expect(rows.find(row => row.label === '脚本标题')?.status).toBe('文本不同');
    expect(rows.find(row => row.label === '完整口播')?.status).toBe('文本相同');
  });
  it('只归一空白，不移除标点、英文词间空格或镜头边界', () => {
    const a = { shots: [{ voiceover: ' red   cup ' }, { voiceover: 'new cup' }] };
    expect(recreationComparisonRows(a, { shots: [{ voiceover: 'red cup' }, { voiceover: 'new cup' }] }).find(row => row.label === '完整口播')?.status).toBe('文本相同');
    for (const shots of [[{ voiceover: 'redcup' }, { voiceover: 'new cup' }], [{ voiceover: 'red cup!' }, { voiceover: 'new cup' }], [{ voiceover: 'red cup new cup' }]]) {
      expect(recreationComparisonRows(a, { shots }).find(row => row.label === '完整口播')?.status).toBe('文本不同');
    }
  });
  it.each([{}, { shots: [] }, { shots: [{ voiceover: '   ' }] }, { shots: [{ voiceover: '五百毫升' }, {}] }])('缺失内容标为待补齐，不当作文本相同：%j', other => {
    expect(recreationComparisonRows(plan, other).find(row => row.label === '完整口播')?.status).toBe('待补齐');
    expect(recreationComparisonRows(other, other).find(row => row.label === '完整口播')?.status).toBe('待补齐');
  });
  it('时长按有效镜头累计，不使用过时的顶层时长', () => {
    expect(recreationShotSummary(plan.shots)).toBe('2 镜头 · 5 秒');
    expect(recreationShotSummary([{ durationSeconds: 0.1 }, { durationSeconds: 0.2 }])).toBe('2 镜头 · 0.3 秒');
    expect(recreationShotSummary()).toBe('0 镜头 · 时长待补齐');
  });
  it.each([undefined, 0, -1, NaN, Infinity])('不将无效或缺失时长展示为完整总时长：%s', durationSeconds => {
    expect(recreationShotSummary([{ durationSeconds: 2 }, { durationSeconds }])).toBe('2 镜头 · 时长待补齐');
  });
  it('导出仅包含当前两版白名单对照及状态，不包含嵌套版本或内部证据', () => {
    const rows = recreationComparisonRows(plan, { ...plan, variants: [{ title: 'SECRET_NESTED' }], shots: [] });
    const content = recreationComparisonText(rows, '第 1 版 · 结构借鉴', '第 2 版 · 场景变化', ['分镜待确认', '任务状态待同步']);
    expect(content).toContain('不代表语义差异或成片质量验收');
    expect(content).toContain('分镜待确认'); expect(content).toContain('任务状态待同步');
    expect(content).toContain('镜头 2：日常补水'); expect(content).toContain('未填写');
    expect(content).not.toContain('SECRET_');
  });
});
