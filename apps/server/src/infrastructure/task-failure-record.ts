import { randomUUID } from 'node:crypto';

export type TaskFailureRecord = {
  id: string;
  occurredAt: string;
  source: string;
  taskId: string;
  workspaceId?: string | null;
  errorCode: string;
  errorMessage: string;
  details: Record<string, unknown>;
};

export function redactFailureText(value: string): string {
  return value
    .replace(/\b(?:https?|postgres(?:ql)?|rediss?):\/\/[^\s"<>]+/gi, '[REDACTED_URL]')
    .replace(/\b(?:Bearer|Basic)\s+[a-z0-9._~+/=-]+/gi, '[REDACTED_AUTH]')
    .replace(/\bsk[-_][a-z0-9_-]+/gi, '[REDACTED_KEY]')
    .replace(/\bdata:[^\s]+/gi, '[REDACTED_DATA]')
    .replace(/("?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie|session|prompt|transcript|verification[_-]?code|otp|phone|display[_-]?name)"?\s*[:=]\s*)[^\r\n]*/gi, '$1[REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .slice(0, 1500);
}

const allowedDetails = new Set([
  'status', 'fromStatus', 'taskType', 'stepType', 'workflowId', 'batchId', 'productId', 'videoId',
  'provider', 'model', 'providerRequestId', 'progress', 'retryCount', 'attempts', 'stage', 'videoStage',
  'httpStatus', 'upstreamCode', 'upstreamRequestId', 'submissionRejected', 'videoModel', 'seconds',
  'size', 'resolution', 'ratio', 'operation', 'automaticRetry', 'queue', 'jobId', 'connectionId',
  'campaignId', 'eventId', 'errorName', 'requestId', 'method', 'route', 'statusCode',
  'timingPolicy', 'policyVersion', 'targetSeconds', 'totalToleranceSeconds', 'variantIndex', 'shotIndex', 'requestedSeconds', 'containerSeconds', 'videoSeconds',
  'videoStartSeconds', 'audioStartSeconds', 'decodedSamples', 'decodedAudioSeconds', 'sourceFrameCount',
  'sourceFrameRate', 'outputSeconds', 'adjustmentSeconds', 'cumulativeAdjustmentSeconds', 'avDifferenceSeconds',
  'mismatchKind', 'reviewRequired', 'expectedTextSha256', 'actualTextSha256', 'expectedLength', 'actualLength',
  'generatedAssetId', 'providerJobId', 'sourceSha256',
  'detectedTextCount', 'ocrModel',
]);

function safeScalar(value: unknown) {
  if (typeof value === 'string') return redactFailureText(value);
  if (typeof value === 'boolean' || value === null || typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

export function sanitizeFailureRecord(record: TaskFailureRecord): TaskFailureRecord {
  const details: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record.details)) {
    if (!allowedDetails.has(key)) continue;
    const safe = safeScalar(value);
    if (safe !== undefined) details[key] = safe;
  }
  if (Array.isArray(record.details.shots)) {
    details.shots = record.details.shots.slice(0, 100).map(shot => {
      const safe: Record<string, unknown> = {};
      if (shot && typeof shot === 'object') for (const key of ['variantIndex', 'shotIndex', 'providerJobId', 'assetId']) {
        const value = safeScalar(shot[key]);
        if (value !== undefined) safe[key] = value;
      }
      return safe;
    });
  }
  return {
    id: record.id, occurredAt: record.occurredAt, source: redactFailureText(record.source),
    taskId: redactFailureText(record.taskId), workspaceId: record.workspaceId,
    errorCode: redactFailureText(record.errorCode), errorMessage: redactFailureText(record.errorMessage), details,
  };
}

export function taskFailureRecord(input: {
  source: string; taskId: string; workspaceId?: string; error: unknown; details?: Record<string, unknown>;
}): TaskFailureRecord {
  const error = input.error;
  const fields = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const details = { ...input.details };
  for (const key of ['name', 'httpStatus', 'upstreamCode', 'upstreamRequestId', 'submissionRejected']) {
    if (fields[key] !== undefined) details[key === 'name' ? 'errorName' : key] = fields[key];
  }
  return sanitizeFailureRecord({
    id: randomUUID(), occurredAt: new Date().toISOString(), source: input.source, taskId: input.taskId,
    workspaceId: input.workspaceId,
    errorCode: typeof fields.code === 'string' ? fields.code : 'BACKGROUND_TASK_FAILED',
    errorMessage: typeof fields.message === 'string' ? fields.message : typeof error === 'string' ? error : 'Background task failed',
    details,
  });
}
