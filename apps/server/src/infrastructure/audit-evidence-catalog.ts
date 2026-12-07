import { digest, record } from './reference-expression-blueprint.js';
import type { OriginalPlan } from './original-plan.js';
import type { OutputIssue } from './structured-output.js';

type Entry = { id: string; path: string; quote: string; shotIndex?: number; field?: 'voiceover' | 'subtitle' | 'visual' };
export type AuditEvidenceCatalog = { version: 1; fingerprint: string; entries: Entry[] };

/** Only executed shot/timeline values, never review metadata or product claims. */
export function auditEvidenceCatalog(plan: OriginalPlan, scope: string, compact = false): AuditEvidenceCatalog {
  const values: Omit<Entry, 'id'>[] = [];
  const append = (path: string, value: unknown, shotIndex?: number, field?: Entry['field']) => {
    if (typeof value !== 'string') return;
    const text = value.replace(/\r\n?/g, '\n');
    for (let offset = 0; offset < text.length; offset += 400) {
      const quote = text.slice(offset, offset + 400);
      if (quote.trim()) values.push({ path: `${path}/${offset}`, quote, ...(shotIndex ? { shotIndex } : {}), ...(field ? { field } : {}) });
    }
  };
  plan.shots.forEach((shot, index) => {
    for (const key of ['visual', 'voiceover', 'subtitle', 'action', 'camera', 'performance'] as const) {
      append(`/shots/${index}/${key}`, shot[key], index + 1, ['visual', 'voiceover', 'subtitle'].includes(key) ? key as Entry['field'] : undefined);
    }
    shot.shotPlan?.actionBeats.forEach((beat, b) => append(`/shots/${index}/shotPlan/actionBeats/${b}/action`, beat.action, index + 1));
  });
  plan.storyTimeline?.beats.forEach((beat, index) => {
    for (const key of ['visual', 'action', 'openingState', 'endingState'] as const) append(`/storyTimeline/beats/${index}/${key}`, beat[key]);
  });
  const fingerprint = digest({ scope, shots: plan.shots, storyTimeline: plan.storyTimeline, values });
  return { version: 1, fingerprint, entries: values.map((entry, index) => ({ ...entry, id: `ev_${compact ? fingerprint.slice(0, 24) : fingerprint}_${index + 1}` })) };
}

/** Expand only server-owned IDs; downstream semantic validators still check scope and approval. */
export function resolveAuditEvidence(value: unknown, catalog: AuditEvidenceCatalog, tolerateExtraReferences = false): { output: unknown; issues: OutputIssue[] } {
  if (!record(value)) return { output: value, issues: [] };
  const output = structuredClone(value), issues: OutputIssue[] = [];
  const entries = new Map(catalog.entries.map(entry => [entry.id, entry]));
  const resolve = (id: unknown, path: string, benefit = false) => {
    const entry = typeof id === 'string' ? entries.get(id) : undefined;
    if (!entry || benefit && (!entry.field || !entry.shotIndex)) {
      issues.push({ path, keyword: 'evidenceId', message: 'reference must identify an eligible field in the current script catalog' });
      return undefined;
    }
    return entry;
  };
  for (const group of ['creativeReview', 'referenceAdaptationReview']) {
    const review = output[group];
    if (!record(review)) continue;
    for (const [key, check] of Object.entries(review)) if (record(check) && Array.isArray(check.evidence)) {
      if (tolerateExtraReferences) {
        const valid = check.evidence.filter(id => typeof id === 'string' && entries.has(id));
        if (valid.length) { check.evidence = valid.map(id => entries.get(id as string)!.quote); continue; }
      }
      check.evidence = check.evidence.map((id, index) => resolve(id, `/${group}/${key}/evidence/${index}`)?.quote ?? '');
    }
  }
  if (Array.isArray(output.requiredBenefitReview)) output.requiredBenefitReview.forEach((review, index) => {
    if (!record(review) || !Array.isArray(review.evidence)) return;
    let references: unknown[] = review.evidence;
    if (tolerateExtraReferences) {
      const valid = references.filter(ref => {
        const entry = record(ref) && typeof ref.evidenceId === 'string' ? entries.get(ref.evidenceId) : undefined;
        return entry?.shotIndex && entry.field;
      });
      if (valid.length) references = valid;
    }
    review.evidence = references.map((ref, e) => {
      const entry = resolve(record(ref) ? ref.evidenceId : undefined, `/requiredBenefitReview/${index}/evidence/${e}`, true);
      return entry ? { shotIndex: entry.shotIndex, field: entry.field, quote: entry.quote } : {};
    });
  });
  return { output, issues: issues.slice(0, 20) };
}
