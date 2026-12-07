import type { OutputContract } from './structured-output.js';
import { adaptationDimensions } from './reference-adaptation-plan.js';

export const creativeAuditDimensions = ['hook', 'benefitConnection', 'demonstration', 'spokenNaturalness', 'rhythm', 'platformFit', 'distinctness'];
export const contentAuditDimensions = ['requiredFit', 'actionFeasible', 'narrativeComplete', 'readable', 'planConsistent'];
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const array = (items: unknown, maxItems: number) => ({ type: 'array', items, maxItems });
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: 'null' }] });
const checks = (dimensions: readonly string[]) => object(Object.fromEntries(dimensions.map(key => [key, object({
  passed: { type: 'boolean' }, reason: text(1200), evidence: { ...array(text(500), 5), minItems: 1 },
})])));

export function fissionAuditContract(options: { creativeReview: boolean; adaptation: boolean; referenceAdaptation: boolean; requiredCount: number; visualAdjustment: boolean; evidenceIds?: boolean; efficient?: boolean }): OutputContract {
  const properties: Record<string, unknown> = {
    approved: { type: 'boolean' }, issues: array(text(2000), 30), warnings: array(text(400), 10),
  };
  if (options.efficient) properties.repairAction = { type: 'string', enum: ['none', 'rewrite', 'needs-input'] };
  if (options.creativeReview) properties.creativeReview = nullable(checks(creativeAuditDimensions));
  if (options.adaptation) properties.contentReview = nullable(object(Object.fromEntries(contentAuditDimensions.map(key => [key, { type: 'boolean' }]))));
  if (options.referenceAdaptation) properties.referenceAdaptationReview = nullable(checks(adaptationDimensions));
  if (options.requiredCount) properties.requiredBenefitReview = nullable(array(object({
    requirementIndex: { type: 'integer', minimum: 1, maximum: options.requiredCount },
    coverage: { type: 'string', enum: ['explicit', 'implicit', 'missing'] }, highlighted: { type: 'boolean' }, reason: text(1000),
    evidence: array(options.evidenceIds ? object({ evidenceId: text(100) }) : object({ shotIndex: { type: 'integer', minimum: 1 }, field: { type: 'string', enum: ['voiceover', 'subtitle', 'visual'] }, quote: text(2000) }), 10),
  }), options.requiredCount));
  if (options.visualAdjustment) properties.visualAdjustments = nullable(array(object({
    shotIndex: { type: 'integer', minimum: 1 }, field: { type: 'string', enum: ['visual', 'videoPrompt'] }, phrase: text(500),
  }), 6));
  return { name: options.evidenceIds ? 'fission_audit_evidence_v1' : 'fission_audit_v1', version: 1, schema: object(properties) };
}
