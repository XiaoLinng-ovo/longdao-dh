export const DEFAULT_TASK_TIMEOUT_SECONDS = 1800;
export const DEFAULT_TASK_MAX_RETRIES = 3;

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function normalizeTimeout(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return DEFAULT_TASK_TIMEOUT_SECONDS;
  return Math.min(86400, Math.max(1, Math.round(seconds)));
}

export function normalizeMaxRetries(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TASK_MAX_RETRIES;
  return Math.min(20, Math.max(0, Math.round(value)));
}
