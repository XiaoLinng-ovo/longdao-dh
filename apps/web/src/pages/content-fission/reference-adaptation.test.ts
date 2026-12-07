import { describe, expect, it } from 'vitest';
import { normalizeReferenceAdaptation } from './reference-adaptation';
describe('reference adaptation normalization', () => {
  it('preserves all original evidence and trace metadata for server-side validation', () => {
    const value = { version: 1, evidence: { status: 'partial', observations: [{ id: 'o1', text: '杯盖' }], limitations: [] }, mechanisms: [{ id: 'm1', function: '揭示' }],
      selected: { angle: '结构', whyItFitsProduct: '结构明确', mappings: [{ mechanismId: 'm1', decision: 'replace', reason: '新商品', expression: '杯盖' }] }, alternatives: ['preserved'], timelineTrace: ['preserved'], selectionReason: 'preserved',
      review: { subject: 'preserved', checks: [{ dimension: 'progression', passed: true, reason: '有推进' }] } };
    expect(normalizeReferenceAdaptation(value)).toEqual(value);
  });
  it('ignores malformed summaries and drops malformed review instead of crashing rendering', () => {
    expect(normalizeReferenceAdaptation({ version: 1, selected: {} })).toBeUndefined();
    expect(normalizeReferenceAdaptation({ version: 1, evidence: { status: 'partial', limitations: [] }, selected: { angle: 'a', whyItFitsProduct: 'b', mappings: [] }, mechanisms: [], review: { checks: [null] } })?.review).toBeUndefined();
  });
});
