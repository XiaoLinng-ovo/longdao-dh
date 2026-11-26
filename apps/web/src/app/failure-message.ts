export function isCancelled(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'name' in error && (error.name === 'AbortError' || error.name === 'CancelledError'));
}

const smtpFailureReasons = new Map([
  ['SMTP_VERIFY_FAILED', 'SMTP 连接测试失败，请检查邮箱配置或稍后重试'],
  ['SMTP_TEST_FAILED', '测试邮件发送失败，请检查邮箱配置或稍后重试'],
  ['SMTP_DIAGNOSTICS_REQUIRED', '邮箱测试功能待更新，请联系平台管理员'],
  ['SMTP_RESULT_UNRECORDED', '邮箱测试已执行，但结果暂时无法确认，请先核对状态，不要重复发送'],
]);

/** Never put transport bodies, credentials or provider stack traces into a toast. */
export function failureMessage(error: unknown, operation = '操作'): string {
  const value = error as { status?: number; statusCode?: number; requestId?: string; code?: string } | null;
  const status = value?.status ?? value?.statusCode;
  let reason = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (status === 401) reason = '登录已过期，请重新登录';
  else if (status === 403) reason = '没有执行此操作的权限，请联系管理员';
  else if (status === 413) reason = '文件超过大小限制，请选择较小的文件';
  else if (status === 429) reason = '请求过于频繁，请稍后重试';
  else if (status && status >= 500) reason = smtpFailureReasons.get(value?.code ?? '') ?? '服务暂时不可用，请稍后重试';
  if (!/[\u3400-\u9fff]/.test(reason) || reason.length > 180 ||
    /https?:\/\/|postgres(?:ql)?:|bearer\s|api[_-]?key|secret|token|password|SELECT\s|INSERT\s|UPDATE\s|\bat\s+\S+\s*\(/i.test(reason)) {
    reason = '服务或网络暂时不可用，请稍后重试';
  }
  const requestId = value?.requestId;
  const reference = requestId && /^[a-zA-Z0-9_-]{1,64}$/.test(requestId) ? '（问题编号：' + requestId + '）' : '';
  return operation + '失败：' + reason + reference;
}
