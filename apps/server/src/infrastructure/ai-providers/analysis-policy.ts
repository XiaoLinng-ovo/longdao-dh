export function analysisRequestPolicy(taskType: string, parameters?: Record<string, unknown>) {
  if(parameters?.draftFirstVersion===1&&['creative-screening','storyboard','batch-fission'].includes(taskType))return {timeoutMs:600_000,maxRetries:0};
  // Large creative payloads can have a healthy connection but still need more
  // time for the model to finish its full structured script response.
  if (parameters?.creativeEfficiencyVersion === 1 && ['storyboard', 'batch-fission'].includes(taskType)) return { timeoutMs: 600_000, maxRetries: 0 };
  if (parameters?.productionDraftVersion === 1 && ['storyboard', 'batch-fission'].includes(taskType)) return { timeoutMs: 300_000, maxRetries: 0 };
  if(parameters?.referenceModelRequestJournalVersion===1)return {timeoutMs:180000,maxRetries:0};
  if(parameters?.referenceReviewRequestJournalVersion===1)return {timeoutMs:60000,maxRetries:0};
  if (parameters?.creativeRequestJournalVersion === 1) return { timeoutMs: 300_000, maxRetries: 0 };
  if (taskType === 'output-quality-review') return { timeoutMs: 120_000, maxRetries: 0 };
  if (taskType === 'creative-screening') return { timeoutMs: 60_000, maxRetries: 0 };
  if (taskType === 'transcript-proofread') return { timeoutMs: 60_000, maxRetries: 0 };
  if (taskType === 'frame-analysis' && parameters?.workflowVersion === 2) return { timeoutMs: 180_000, maxRetries: 0 };
  return null;
}

export function referenceTranscriptionTimeout(durationSeconds: number): number {
  return Math.min(300_000, Math.max(120_000, Math.ceil(durationSeconds * 1500)));
}
