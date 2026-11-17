// Only explicit request rejections are safe to submit again without a provider job ID.
export function isRejectedVideoSubmission(stage: string, status?: number, upstream?: { code?: string; dispatch?: string }) {
  return stage === 'submit' && ([400, 401, 403, 404, 405, 413, 415, 422].includes(status ?? 0) ||
    (status === 409 && upstream?.code === 'video_pricing_changed' && upstream.dispatch === 'rejected'));
}

export function isLegacyRejectedVideoSubmission(code: string | null, message: string | null) {
  const match = /^提交视频镜头接口返回 HTTP (\d{3})(?:，|；|$)/.exec(message ?? '');
  return code === 'VIDEO_PROVIDER_HTTP_ERROR' && Boolean(match && isRejectedVideoSubmission('submit', Number(match[1])));
}
