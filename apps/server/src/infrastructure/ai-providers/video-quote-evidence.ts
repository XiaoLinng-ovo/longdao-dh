import { createHash } from 'node:crypto';

export type VideoQuoteEvidence = {
  version: 1;
  kind: 'observed-quote-only';
  observedAt: string;
  expiresAt: string | null;
  pricingVersionSha256: string;
  monetaryStatus: 'observed' | 'unavailable';
  amount: string | null;
  currency: string | null;
  request: { model: string; operation: string; resolution: string; duration_seconds: number };
};

export function videoQuoteEvidence(value: Record<string, unknown>, request: VideoQuoteEvidence['request'], expiresAt?: number): VideoQuoteEvidence {
  // Preserve exact decimals. A quote is neither a debit nor a guaranteed spending ceiling.
  const observed = typeof value.amount === 'string' && value.amount.trim() === value.amount && /^(0|[1-9][0-9]{0,14})(\.[0-9]{1,12})?$/.test(value.amount)
    && typeof value.currency === 'string' && value.currency.length === 3 && /^[A-Z]{3}$/.test(value.currency);
  return { version: 1, kind: 'observed-quote-only', observedAt: new Date().toISOString(),
    expiresAt: expiresAt === undefined ? null : new Date(expiresAt).toISOString(),
    pricingVersionSha256: createHash('sha256').update(value.pricing_version as string).digest('hex'),
    monetaryStatus: observed ? 'observed' : 'unavailable',
    amount: observed ? value.amount as string : null, currency: observed ? value.currency as string : null,
    request: { ...request } };
}

export function validVideoQuoteEvidence(value: unknown): value is VideoQuoteEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>, r = v.request as Record<string, unknown> | undefined;
  const fields = ['version','kind','observedAt','expiresAt','pricingVersionSha256','monetaryStatus','amount','currency','request'];
  const iso = (date: unknown) => typeof date === 'string' && Number.isFinite(Date.parse(date)) && new Date(date).toISOString() === date;
  if (Object.keys(v).length !== fields.length || !fields.every(key => Object.hasOwn(v,key)) || v.version !== 1 || v.kind !== 'observed-quote-only'
    || !iso(v.observedAt) || !(v.expiresAt === null || iso(v.expiresAt))
    || typeof v.pricingVersionSha256 !== 'string' || v.pricingVersionSha256.length !== 64 || !/^[a-f0-9]{64}$/.test(v.pricingVersionSha256)
    || !r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).length !== 4
    || !['model','operation','resolution','duration_seconds'].every(key => Object.hasOwn(r,key))
    || typeof r.model !== 'string' || r.model.trim() !== r.model || !/^[a-zA-Z0-9._:/-]{1,128}$/.test(r.model)
    || !['image-to-video','text-to-video'].includes(r.operation as string) || !['720p','1080p'].includes(r.resolution as string)
    || !Number.isInteger(r.duration_seconds) || Number(r.duration_seconds) < 1 || Number(r.duration_seconds) > 180) return false;
  return v.monetaryStatus === 'unavailable' ? v.amount === null && v.currency === null
    : v.monetaryStatus === 'observed' && typeof v.amount === 'string' && v.amount.trim() === v.amount && /^(0|[1-9][0-9]{0,14})(\.[0-9]{1,12})?$/.test(v.amount)
      && typeof v.currency === 'string' && v.currency.length === 3 && /^[A-Z]{3}$/.test(v.currency);
}
