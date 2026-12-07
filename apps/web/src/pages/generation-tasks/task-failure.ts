import type { GenerationTask } from '../../features/workspace/types';

export function taskFailure(task: Pick<GenerationTask, 'errorCode'>): { message: string; blocked: boolean } {
  const code = task.errorCode ?? '';
  if (code === 'FISSION_PRODUCT_EVIDENCE_REQUIRED') return { message: '脚本草稿已保留。部分必写内容缺少商品工艺、认证或等级依据，请按具体原因补充商品资料或调整要求；系统未继续反复改稿。', blocked: false };
  if (code === 'CREATIVE_REQUEST_BUDGET_EXHAUSTED') return { message: '本版自动修复次数达到保护上限，已保留脚本检查点；这不是账户余额不足，也不是内容过长。请先核查具体审核原因，避免重复生成。', blocked: false };
  if (['CREATIVE_EXECUTION_UNKNOWN', 'CREATIVE_RECOVERY_CONFIRMATION_REQUIRED'].includes(code)) return { message: '上次创意请求的执行结果未知，系统已停止自动重发。请核查网关记录；点击重试可确认重复计费风险并授权重新请求。', blocked: false };
  if (code === 'AI_PROVIDER_TIMEOUT') return { message: '模型生成未在等待时限内返回，连接测试正常不代表完整生成成功。请先核查网关记录；重试可能重复计费，需要再次确认。', blocked: false };
  if (code === 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED') return { message: '实际时长超出自动适配范围，已保留片段。请先预览或下载核对，不能通过重复生成自动放行。', blocked: true };
  if (code === 'VIDEO_PROVIDER_DURATION_MISMATCH') return { message: '上游时长信息需核对，任务号已保留。恢复前请确认时长策略，不会自动重新提交视频。', blocked: false };
  if (code === 'VIDEO_SUBMISSION_UNCERTAIN') return { message: '服务商是否已接单尚未确认，请先申诉核查，避免重复生成。', blocked: true };
  if (code.includes('CONTINUATION')) return { message: '前后片段的接续来源不匹配，请先核查受影响片段，不能直接复用或自动重做。', blocked: true };
  if (['ORIGINAL_NATIVE_SCRIPT_MISMATCH', 'ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'].includes(code)) return { message: '原声与文案的校验未通过，可先核听已生成镜头。', blocked: false };
  if (code.includes('HTTP') || code.includes('PROVIDER')) return { message: '生成服务返回异常，请核查配置或提交申诉；恢复前需确认生成计划。', blocked: false };
  if (code.includes('TIMEOUT')) return { message: '任务等待超时，请核查已生成片段和服务商任务后再确认恢复。', blocked: false };
  return { message: '任务未完成，可提交申诉核查；恢复前请确认已有结果及可能新增的费用。', blocked: false };
}

export const taskStatusLabels: Record<string, string> = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
