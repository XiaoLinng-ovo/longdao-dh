import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';

export type OutputIssue = { path: string; keyword: string; message: string };
export type OutputContract = { name: string; version: 1; schema: Record<string, unknown> };
export type StructuredOutputMode = 'text' | 'json_object' | 'json_schema';
const ajv = new Ajv({ allErrors: true, strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false });
const validators = new Map<string, ValidateFunction>();

export function validateOutput(value: unknown, contract: OutputContract): OutputIssue[] {
  const key = JSON.stringify(contract);
  let validate = validators.get(key);
  if (!validate) {
    validate = ajv.compile(contract.schema);
    validators.set(key, validate);
  }
  if (validate(value)) return [];
  return (validate.errors ?? []).slice(0, 20).map((error: ErrorObject) => ({
    path: error.instancePath + (error.keyword === 'required' ? '/' + String(error.params.missingProperty) : ''),
    keyword: error.keyword, message: error.message ?? 'invalid',
  }));
}

export function decodeStructuredOutput(content: string): { parsed?: unknown; text: string; normalization: 'none' | 'code-fence' } {
  const text = content.trim();
  const fence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  const candidate = fence ? fence[1].trim() : text;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object') return { parsed, text, normalization: fence ? 'code-fence' : 'none' };
  } catch { /* Preserve ambiguous or malformed output without editing its contents. */ }
  return { text, normalization: fence ? 'code-fence' : 'none' };
}

// Only deployment-owned connection policies can enable protocol features; task prompts cannot.
export function connectionOutputMode(baseUrl: string, model: string, policyJson = process.env.AI_STRUCTURED_OUTPUT_POLICIES): StructuredOutputMode {
  if (!policyJson) return 'text';
  let policies: unknown;
  try { policies = JSON.parse(policyJson); } catch { throw new Error('AI_STRUCTURED_OUTPUT_POLICIES must be a JSON array'); }
  if (!Array.isArray(policies)) throw new Error('AI_STRUCTURED_OUTPUT_POLICIES must be a JSON array');
  const matches = policies.filter(item => item && typeof item === 'object' && item.baseUrl === baseUrl.replace(/\/+$/, '') && item.model === model);
  if (matches.length > 1) throw new Error('Duplicate structured output connection policy');
  const mode = matches[0]?.mode;
  if (mode === undefined) return 'text';
  if (!['text', 'json_object', 'json_schema'].includes(mode)) throw new Error('Invalid structured output connection mode');
  return mode;
}
