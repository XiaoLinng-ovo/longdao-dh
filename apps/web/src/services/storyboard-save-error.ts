import { failureMessage } from '../app/failure-message';

export function storyboardSaveError(cause: unknown) {
  const error = cause as { code?: string; status?: number; requestId?: string } | null;
  const known: Record<string, string> = {
    FISSION_DRAFT_CONFLICT: '该脚本已被其他页面更新，请核对最新版本后再保存；当前编辑内容已保留',
    FISSION_ITEM_NOT_FOUND: '该素材已被移除，请检查任务是否仍然存在',
    FISSION_BATCH_NOT_FOUND: '该创作任务不存在或已被移除',
    DRAFT_TOO_LARGE: '脚本内容过大，请精简内容后重试',
    INVALID_REQUEST: '提交内容格式不符合要求，请核对脚本内容后重试',
  };
  if (error?.code && known[error.code]) return failureMessage(Object.assign(new Error(known[error.code]), { requestId: error.requestId }), '保存');
  return failureMessage(cause, '保存');
}
