import { describe, expect, it } from 'vitest';
import { sourceScriptRows, normalizeProductionTips, methodLogicSteps } from './script-presentation';
describe('原片统一拆解表时间对齐', () => {
  const matches = [{ sourceStartSeconds: 0, sourceEndSeconds: 3, visual: '白杯特写', sellingPoint: '杯身颜色', analysis: '问题引入' }, { sourceStartSeconds: 5, sourceEndSeconds: 7, visual: '杯盖特写', sellingPoint: '杯盖外观' }];
  it('原口播保持完整，一段可以匹配多个有交集的镜头', () => {
    const rows = sourceScriptRows([{ start: 0, end: 6, text: '真实原口播' }], matches);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ start: 0, end: 6, voiceover: '真实原口播', visual: '白杯特写\n杯盖特写', analysis: '问题引入' });
  });
  it('未采样时段不借用邻近画面，无口播镜头仍保留', () => {
    const rows = sourceScriptRows([{ start: 3, end: 5, text: '待匹配' }], matches, [{ timestampSeconds: 2.9, url: '/before.png' }, { timestampSeconds: 5, url: '/after.png' }]);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({ voiceover: '待匹配', visual: '', sellingPoint: '' });
    expect(rows[1].frame).toBeUndefined();
    expect(rows[0].voiceover).toBeUndefined();
  });
  it('原片口播不采用模型字幕替代', () => {
    const rows = sourceScriptRows([{ start: 0, end: 3, text: '真实口播' }], [{ ...matches[0], subtitle: '模型建议' }], [{ timestampSeconds: 1, url: '/frame.png' }]);
    expect(rows[0].frame?.url).toBe('/frame.png');
    expect(rows[0].voiceover).toBe('真实口播');
    expect(rows[0].subtitle).toBeUndefined();
  });
  it('无效时间编辑不丢文字，旧数据不伪造 Tips', () => {
    expect(sourceScriptRows([{ start: NaN, end: 3, text: '未保存修改' }], matches).at(-1)?.voiceover).toBe('未保存修改');
    expect(normalizeProductionTips(undefined)).toEqual([]);
    expect(methodLogicSteps({ hookPattern: '提问', pacing: '完整节奏未确认' })).toHaveLength(2);
  });
});
