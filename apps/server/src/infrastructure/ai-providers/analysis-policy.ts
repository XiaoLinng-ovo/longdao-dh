export function analysisRequestPolicy(taskType: string, parameters?: Record<string, unknown>) {
  if (taskType === 'transcript-proofread') return { timeoutMs: 60_000, maxRetries: 0 };
  if (taskType === 'frame-analysis' && parameters?.workflowVersion === 2) return { timeoutMs: 180_000, maxRetries: 0 };
  return null;
}

export function referenceTranscriptionTimeout(durationSeconds: number): number {
  return Math.min(300_000, Math.max(120_000, Math.ceil(durationSeconds * 1500)));
}
