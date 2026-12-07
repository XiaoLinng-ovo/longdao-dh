import { creativeRequestLimits, creativeRequestLimitsFor } from './creative-request-journal.js';

type Receipt = { variant: number; stage: string; status: string; errorCode: string | null; issues: unknown };
const formatCodes = new Set(['AI_OUTPUT_JSON_INVALID', 'AI_OUTPUT_SCHEMA_INVALID', 'AI_OUTPUT_TRUNCATED']);

/** Whitelist counters and structural paths, never provider text, prompts or quotes. */
export function structuredGenerationDiagnostics(rows: Receipt[], pendingScript: boolean, completedScripts: number, recovery?: unknown, parameters: Record<string, unknown> = {}) {
  const limits = creativeRequestLimitsFor(parameters);
  const stages = new Map<string, { variant: number; stage: string; used: number; limit: number; failed: number; formatFailures: number; uncertain: number; paths: string[] }>();
  for (const row of rows) {
    if (!Object.hasOwn(creativeRequestLimits, row.stage) || !Number.isSafeInteger(row.variant) || row.variant < 1) continue;
    const key = `${row.variant}:${row.stage}`;
    const stage = stages.get(key) ?? { variant: row.variant, stage: row.stage, used: 0,
      limit: limits[row.stage as keyof typeof limits], failed: 0, formatFailures: 0, uncertain: 0, paths: [] };
    stage.used++;
    if (row.status === 'failed') stage.failed++;
    if (row.status === 'running' || row.status === 'unknown-execution') stage.uncertain++;
    if (formatCodes.has(row.errorCode ?? '')) stage.formatFailures++;
    if (Array.isArray(row.issues)) for (const issue of row.issues.slice(0, 20)) {
      const path = issue && typeof issue === 'object' && 'path' in issue ? issue.path : undefined;
      if (typeof path === 'string' && path.length <= 200 && /^(?:\/[A-Za-z0-9_-]+)*$/.test(path) && !stage.paths.includes(path) && stage.paths.length < 20) stage.paths.push(path);
    }
    stages.set(key, stage);
  }
  const event = recovery && typeof recovery === 'object' ? recovery as Record<string, unknown> : {};
  const lastAuditRecovery = Number.isSafeInteger(event.variantIndex) && Number(event.variantIndex) > 0 &&
    Number.isSafeInteger(event.attempt) && Number(event.attempt) >= 2 && Number(event.attempt) <= creativeRequestLimits.audit
    ? { variant: Number(event.variantIndex), attempt: Number(event.attempt) } : null;
  return { pendingScript, completedScripts, lastAuditRecovery, stages: [...stages.values()].sort((a, b) => a.variant - b.variant || a.stage.localeCompare(b.stage)) };
}
