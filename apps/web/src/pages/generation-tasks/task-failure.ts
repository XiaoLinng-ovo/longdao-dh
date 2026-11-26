import type { GenerationTask } from '../../features/workspace/types';

export function taskFailure(task: Pick<GenerationTask, 'errorCode'>): { message: string; blocked: boolean } {
  const code = task.errorCode ?? '';
  if (code === 'VIDEO_SUBMISSION_UNCERTAIN') return { message: '服务商是否已接单尚未确认，请先申诉核查，避免重复生成。', blocked: true };
  if (code.includes('CONTINUATION')) return { message: '前后片段的接续来源不匹配，请先核查受影响片段，不能直接复用或自动重做。', blocked: true };
  if (['ORIGINAL_NATIVE_SCRIPT_MISMATCH', 'ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'].includes(code)) return { message: '原声与文案的校验未通过，可先核听已生成镜头。', blocked: false };
  if (code.includes('HTTP') || code.includes('PROVIDER')) return { message: '生成服务返回异常，请核查配置或提交申诉；恢复前需确认生成计划。', blocked: false };
  if (code.includes('TIMEOUT')) return { message: '任务等待超时，请核查已生成片段和服务商任务后再确认恢复。', blocked: false };
  return { message: '任务未完成，可提交申诉核查；恢复前请确认已有结果及可能新增的费用。', blocked: false };
}

export const taskStatusLabels: Record<string, string> = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
