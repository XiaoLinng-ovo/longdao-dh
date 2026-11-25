import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { hashPassword, verifyPassword } from '../apps/server/src/infrastructure/password.js';
import { createQuote, pricingUnits, specificationFingerprint } from '../apps/server/src/modules/billing/service.js';

test('passwords are salted scrypt hashes with constant-length legacy migration support', async () => {
  const first = await hashPassword('correct-password'), second = await hashPassword('correct-password');
  assert.notEqual(first, second);
  assert.ok(first.startsWith('scrypt$'));
  assert.equal(await verifyPassword('correct-password', first), true);
  assert.equal(await verifyPassword('wrong-password', first), false);
  assert.equal(await verifyPassword('correct-password', 'sha256$' + createHash('sha256').update('correct-password').digest('hex')), true);
  for (const hash of [null, '', 'scrypt$$invalid', first + '$extra', 'sha256$no']) assert.equal(await verifyPassword('correct-password', hash), false);
});
test('quote fingerprints ignore JSON key order, but bind every chargeable specification', () => {
  const original = { type: 'batch-fission', productId: 'product', parameters: { count: 2, nested: { a: 1, b: 2 } }, provider: 'provider', model: 'model' };
  assert.equal(specificationFingerprint(original), specificationFingerprint({ ...original, parameters: { nested: { b: 2, a: 1 }, count: 2 } }));
  for (const change of [{ model: 'other' }, { productId: 'other' }, { parameters: { count: 3 } }, { type: 'product-video' }]) assert.notEqual(specificationFingerprint(original), specificationFingerprint({ ...original, ...change }));
});
test('pricing units count each clip and round original duration up to five seconds', () => {
  assert.deepEqual(pricingUnits({ type: 'frame-analysis' }), { service: 'frame-analysis', units: 1, multiplier: 1 });
  assert.deepEqual(pricingUnits({ type: 'batch-fission', parameters: { count: 3 } }), { service: 'video-remix', units: 3, multiplier: 1 });
  assert.deepEqual(pricingUnits({ type: 'batch-fission', parameters: { count: 2, renderMode: 'ai-original', durationSeconds: 16 } }), { service: 'video-original', units: 2, multiplier: 4 });
  for (const count of [-1, 0, 1.5, 21]) assert.throws(() => pricingUnits({ type: 'batch-fission', parameters: { count } }));
  for (const count of [7, 21, 100]) assert.deepEqual(pricingUnits({ type: 'batch-fission', parameters: { count, renderMode: 'ai-original', durationSeconds: 15 } }), { service: 'video-original', units: count, multiplier: 3 });
  for (const count of [-1, 0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => pricingUnits({ type: 'batch-fission', parameters: { count, renderMode: 'ai-original' } }));
});

test('subscription confirmation counts every version without fees and rejects integer overflow', async () => {
  const inserts: unknown[][] = [];
  const client = { query: async (sql: string, args: unknown[]) => {
    assert.doesNotMatch(sql,/byok_pricing_approved|byok_service_rates|billing_grants|billing_ledger/);
    if (sql.includes('enterprise_ai_settings')) return { rows: [{ organizationStatus: 'active', enabled: false }] };
    if (sql.includes('FROM platform_administrators') || sql.includes('JOIN platform_administrators')) return { rows: [] };
    if (sql.includes('FROM workspaces')) return { rows: [{ organizationId: 'org', status: 'active', subscriptionUntil: new Date(Date.now() + 86400000).toISOString(), taskTypes: ['batch-fission'] }] };
    if (sql.includes('FROM memberships')) return { rows: [{ role: 'platform_admin' }] };
    if (sql.includes('INSERT INTO billing_quotes')) { inserts.push(args); return { rows: [{ maxCredits: 0, unitCredits:0, units: args[7],costBreakdown:JSON.parse(String(args[6])) }] }; }
    return { rows: [{ available: 1000 }] };
  } } as unknown as Parameters<typeof createQuote>[0];
  const user = { id: 'user', workspaceId: 'workspace' };
  const input = { type: 'batch-fission', parameters: { count: 21, renderMode: 'ai-original', durationSeconds: 15 } };
  const quote = await createQuote(client, user, input);
  assert.equal(quote.required, true);
  assert.equal(quote.maxCredits, 0);
  assert.equal(quote.units,21);
  assert.equal(quote.costBreakdown.platformCharge,0);
  assert.equal(inserts[0][7],21);
  await assert.rejects(() => createQuote(client, user, { ...input, parameters: { ...input.parameters, count: Number.MAX_SAFE_INTEGER } }), { code: 'BILLING_AMOUNT_TOO_LARGE' });
  assert.equal(inserts.length, 1);
});
