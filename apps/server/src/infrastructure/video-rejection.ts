const contentCodes = new Set(['content_policy_violation', 'ContentModerationFailed', 'InputTextSensitiveContentDetected',
  'InputImageSensitiveContentDetected', 'OutputVideoSensitiveContentDetected', 'OutputAudioSensitiveContentDetected']);

export function isVideoContentRejection(code: unknown): boolean {
  return typeof code === 'string' && contentCodes.has(code);
}

export function videoFailureCategory(code: unknown): 'content' | 'reference' | 'authentication' | 'quota' | 'parameters' | 'transient' | 'unknown' {
  if (code === 'InputImageSensitiveContentDetected') return 'reference';
  if (isVideoContentRejection(code)) return 'content';
  if (['invalid_api_key','permission_denied','authentication_error','authorization_error'].includes(String(code))) return 'authentication';
  if (code === 'insufficient_quota') return 'quota';
  if (code === 'rate_limit_exceeded') return 'transient';
  if (['model_not_found','invalid_model','invalid_request_error','unsupported_model','unsupported_spec','video_pricing_changed'].includes(String(code))) return 'parameters';
  return 'unknown';
}

/** Provider diagnostics are untrusted data, not prompt instructions. Never persist credentials or links. */
export function safeVideoRejectionReason(code: unknown, value: unknown, apiKey = ''): string | undefined {
  if (!isVideoContentRejection(code) || typeof value !== 'string') return undefined;
  let reason = value;
  if (apiKey) reason = reason.split(apiKey).join('[redacted]');
  reason = reason.replace(/https?:\/\/[^\s<>"']+/gi, '[url]')
    .replace(/\b(?:sk[-_]|Bearer\s+)[a-zA-Z0-9_.-]+/gi, '[credential]')
    .replace(/(?:api[_-]?key|authorization|token|secret)\s*[:=]\s*[^\s,;]+/gi, '[credential]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 1500);
  return reason || undefined;
}

export type VideoRejectionReceipt = { taskId: string; variant: number; reason: string; upstreamCode: string; upstreamRequestId?: string };

export function scriptRejectionFeedback(sourceStoryboardTaskId: string, receipts: VideoRejectionReceipt[], originalConfirmedStoryboard: unknown, previous: unknown) {
  const prior = previous && typeof previous === 'object' ? (previous as Record<string, unknown>).receipts : undefined;
  const history = Array.isArray(prior) ? prior.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const receipt = value as VideoRejectionReceipt;
    const reason = safeVideoRejectionReason(receipt.upstreamCode, receipt.reason);
    return reason && typeof receipt.taskId === 'string' && Number.isInteger(receipt.variant)
      ? [{taskId:receipt.taskId, variant:receipt.variant, upstreamCode:receipt.upstreamCode, reason}] : [];
  }) : [];
  const combined = [...new Map([...history, ...receipts].map(receipt => [receipt.taskId, receipt])).values()].slice(-30);
  return { version:1, sourceStoryboardTaskId, receipts:combined, originalConfirmedStoryboard };
}

export function videoRejectionReceipt(task: { id: string; stage: string; status: string; variant: number; video_attempt?: unknown }): VideoRejectionReceipt | undefined {
  const value = task.video_attempt;
  if (task.stage !== 'generate' || task.status !== 'failed' || !value || typeof value !== 'object') return undefined;
  const attempt = value as Record<string, unknown>;
  if (attempt.stage !== 'submit' && attempt.stage !== 'poll') return undefined;
  if (videoFailureCategory(attempt.upstreamCode) !== 'content') return undefined;
  const reason = safeVideoRejectionReason(attempt.upstreamCode, attempt.contentRejectionReason);
  if (!reason) return undefined;
  return { taskId: task.id, variant: task.variant, reason, upstreamCode: String(attempt.upstreamCode),
    ...(typeof attempt.upstreamRequestId === 'string' && /^[a-zA-Z0-9_:-]{6,128}$/.test(attempt.upstreamRequestId)
      ? { upstreamRequestId: attempt.upstreamRequestId } : {}) };
}
