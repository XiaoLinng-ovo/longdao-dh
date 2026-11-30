import type { AiSourceIdentity } from './platform-config.js';

export type ChatUsageObservation = {
  version: 1;
  kind: 'provider-reported-tokens-only';
  scope: 'final-http-attempt-only';
  responseState: 'received' | 'headers-only' | 'not-received';
  availability: 'reported' | 'partial' | 'unavailable' | 'invalid' | 'inconsistent';
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  cachedPromptTokens: number | null;
  reasoningCompletionTokens: number | null;
  sourceConfigId: string | null;
  sourceRevision: number | null;
  supplierCostVerified: false;
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) && value.length === 36;

/** Report only declared fields. Missing usage is not zero and tokens are not an invoice. */
export function observeChatUsage(usage: unknown, responseState: ChatUsageObservation['responseState'], identity?: AiSourceIdentity): ChatUsageObservation {
  const result: ChatUsageObservation = { version: 1, kind: 'provider-reported-tokens-only', scope: 'final-http-attempt-only', responseState, availability: 'unavailable',
    promptTokens: null, completionTokens: null, totalTokens: null, cachedPromptTokens: null, reasoningCompletionTokens: null,
    sourceConfigId: uuid(identity?.sourceConfigId) ? identity.sourceConfigId : null,
    sourceRevision: uuid(identity?.sourceConfigId) && typeof identity?.sourceRevision === 'number' && Number.isSafeInteger(identity.sourceRevision) && identity.sourceRevision > 0 ? identity.sourceRevision : null,
    supplierCostVerified: false };
  if (responseState !== 'received' || usage === undefined || usage === null) return result;
  if (!record(usage)) return { ...result, availability: 'invalid' };
  let invalid = false;
  const read = (object: Record<string, unknown>, key: string): number | null => {
    if (!Object.hasOwn(object,key)) return null;
    if (!count(object[key])) { invalid = true; return null; }
    return object[key];
  };
  result.promptTokens = read(usage,'prompt_tokens');
  result.completionTokens = read(usage,'completion_tokens');
  result.totalTokens = read(usage,'total_tokens');
  for (const [key,field,target] of [
    ['prompt_tokens_details','cached_tokens','cachedPromptTokens'],
    ['completion_tokens_details','reasoning_tokens','reasoningCompletionTokens'],
  ] as const) {
    if (!Object.hasOwn(usage,key)) continue;
    const detail = usage[key];
    if (!record(detail)) { invalid = true; continue; }
    result[target] = read(detail,field);
  }
  const p=result.promptTokens,c=result.completionTokens,total=result.totalTokens;
  const inconsistent = p !== null && c !== null && total !== null && p+c !== total
    || p !== null && result.cachedPromptTokens !== null && result.cachedPromptTokens > p
    || c !== null && result.reasoningCompletionTokens !== null && result.reasoningCompletionTokens > c;
  result.availability = invalid ? 'invalid' : inconsistent ? 'inconsistent'
    : p !== null && c !== null && total !== null ? 'reported'
    : [p,c,total,result.cachedPromptTokens,result.reasoningCompletionTokens].some(value => value !== null) ? 'partial' : 'unavailable';
  return result;
}

export function safeChatRequestId(value: unknown, apiKey: string): string | undefined {
  return typeof value === 'string' && value.trim() === value && value.length >= 6 && value.length <= 128 && /^[a-zA-Z0-9_:-]+$/.test(value)
    && !/^sk[-_]/i.test(value) && !(apiKey && value.includes(apiKey)) ? value : undefined;
}

export function isChatUsageObservation(value: unknown): value is ChatUsageObservation {
  if (!record(value)) return false;
  const fields=['version','kind','scope','responseState','availability','promptTokens','completionTokens','totalTokens','cachedPromptTokens','reasoningCompletionTokens','sourceConfigId','sourceRevision','supplierCostVerified'];
  if (Object.keys(value).length!==fields.length || !fields.every(key=>Object.hasOwn(value,key)) || value.version!==1
    || value.kind!=='provider-reported-tokens-only' || value.scope!=='final-http-attempt-only' || value.supplierCostVerified!==false
    || !['received','headers-only','not-received'].includes(value.responseState as string)
    || !['reported','partial','unavailable','invalid','inconsistent'].includes(value.availability as string)
    || !(value.sourceConfigId===null||uuid(value.sourceConfigId))
    || !(value.sourceRevision===null||value.sourceConfigId!==null&&typeof value.sourceRevision==='number'&&Number.isSafeInteger(value.sourceRevision)&&value.sourceRevision>0)) return false;
  const values=[value.promptTokens,value.completionTokens,value.totalTokens,value.cachedPromptTokens,value.reasoningCompletionTokens];
  if (!values.every(v=>v===null||count(v))) return false;
  if (value.responseState!=='received') return value.availability==='unavailable'&&values.every(v=>v===null);
  if (value.availability==='unavailable') return values.every(v=>v===null);
  const p=value.promptTokens,c=value.completionTokens,total=value.totalTokens;
  const inconsistent=count(p)&&count(c)&&count(total)&&p+c!==total
    || count(p)&&count(value.cachedPromptTokens)&&value.cachedPromptTokens>p
    || count(c)&&count(value.reasoningCompletionTokens)&&value.reasoningCompletionTokens>c;
  if (value.availability==='reported') {
    return count(p)&&count(c)&&count(total)&&!inconsistent;
  }
  if (value.availability==='inconsistent') return inconsistent;
  if (value.availability==='partial') return values.some(v=>v!==null)&&!(count(p)&&count(c)&&count(total))&&!inconsistent;
  // Invalid raw fields are intentionally discarded, so their presence cannot be reconstructed from safe counts.
  return value.availability==='invalid';
}
