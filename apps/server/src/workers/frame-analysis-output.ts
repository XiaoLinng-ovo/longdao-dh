import { validateCreativeMethod } from '../infrastructure/original-plan.js';
import { isRecordLike, nonEmptyString } from './generation-output.js';

export class FrameAnalysisOutputError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'FrameAnalysisOutputError'; }
}

function seconds(value: unknown): number {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value.trim()) ? Number(value.trim()) : NaN;
}

export function normalizeFrameAnalysisOutput(value: unknown, input: { original: boolean; transcribeAudio: boolean; durationSeconds: number }): Record<string, unknown> {
  if (!isRecordLike(value)) throw new FrameAnalysisOutputError('AI_ANALYSIS_OUTPUT_INVALID', '模型未返回有效的结构化分析，原口播检查点会保留');
  if (input.original) {
    try { validateCreativeMethod(value.creativeMethod); }
    catch (error) { throw new FrameAnalysisOutputError('CREATIVE_METHOD_INVALID', error instanceof Error ? error.message : '表现方法无效'); }
  }
  let output = value;
  if (input.transcribeAudio) {
    const fail = (message: string): never => { throw new FrameAnalysisOutputError('SHOT_MATCH_INVALID', '口播转写已保存，镜头匹配结果无效：' + message + '；可重试镜头匹配，不必重复转写'); };
    if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) fail('原视频时长不可用');
    if (!Array.isArray(value.shots) || !value.shots.length || value.shots.length > 50) fail('shots 须为包含 1 至 50 个镜头的数组');
    const shots = (value.shots as unknown[]).map((shot, index) => {
      if (!isRecordLike(shot)) return fail('第 ' + (index + 1) + ' 个镜头不是对象');
      const start = seconds(shot.sourceStartSeconds), end = seconds(shot.sourceEndSeconds);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return fail('第 ' + (index + 1) + ' 个镜头缺少合法的 sourceStartSeconds/sourceEndSeconds 秒数');
      if (start < 0 || end <= start || end > input.durationSeconds) return fail('第 ' + (index + 1) + ' 个镜头时间须在 0 至 ' + input.durationSeconds + ' 秒内，且结束晚于开始');
      if (!nonEmptyString(shot.sellingPoint) || !nonEmptyString(shot.visual)) return fail('第 ' + (index + 1) + ' 个镜头缺少 sellingPoint 卖点或 visual 画面依据');
      return { ...shot, sourceStartSeconds: start, sourceEndSeconds: end };
    });
    output = { ...value, shots };
  }
  if (!['scene', 'person', 'product', 'mood', 'hook', 'direction'].some(key => nonEmptyString(output[key]))) throw new FrameAnalysisOutputError('AI_ANALYSIS_OUTPUT_INVALID', '模型未返回有效的结构化分析，请确认所选模型支持图片输入');
  return output;
}
