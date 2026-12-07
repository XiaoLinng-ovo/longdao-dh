import type { ReferenceAdaptationDetail } from './FissionTasks';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function normalizeReferenceAdaptation(value: unknown): ReferenceAdaptationDetail | undefined {
  if (!record(value) || value.version !== 1 || !record(value.evidence) || !record(value.selected) || !Array.isArray(value.mechanisms)) return undefined;
  if (!['available', 'partial'].includes(String(value.evidence.status)) || !Array.isArray(value.evidence.limitations) || value.evidence.limitations.some(v => typeof v !== 'string')) return undefined;
  if (value.mechanisms.some(m => !record(m) || typeof m.id !== 'string' || typeof m.function !== 'string') || typeof value.selected.angle !== 'string' || typeof value.selected.whyItFitsProduct !== 'string' || !Array.isArray(value.selected.mappings) || value.selected.mappings.some(m => !record(m) || ['mechanismId','decision','reason','expression'].some(k => typeof m[k] !== 'string'))) return undefined;
  const { review: rawReview, ...rest } = value;
  const review = record(rawReview) && Array.isArray(rawReview.checks) && rawReview.checks.every(c => record(c) && typeof c.dimension === 'string' && typeof c.passed === 'boolean' && typeof c.reason === 'string') ? rawReview : undefined;
  // Preserve evidence, alternatives and traces when saving edits; server validates the full contract.
  return { ...rest, ...(review ? { review } : {}) } as ReferenceAdaptationDetail;
}
