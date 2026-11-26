import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import { getEmailVerificationKeyStatus, hashEmailVerificationValue, matchesEmailVerificationHash } from '../apps/server/src/modules/auth/email-verification-keys.ts';

const names = ['NODE_ENV', 'EMAIL_VERIFICATION_SECRET', 'EMAIL_VERIFICATION_PREVIOUS_SECRET', 'EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL', 'SMTP_PASS', 'SETTINGS_ENCRYPTION_KEY'];
let previous: Record<string, string | undefined>;
const oldKey = 'old-independent-key-used-by-instance-one';
const newKey = 'new-independent-key-used-by-all-instances';
const value = 'registration:member@example.test:123456';
const expiresAt = () => new Date(Date.now() + 600_000);
beforeEach(() => {
  previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  process.env.NODE_ENV = 'test';
});
afterEach(() => {
  for (const name of names) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
});

test('development fallback is visible and never reports production readiness', () => {
  assert.equal(getEmailVerificationKeyStatus().source, 'development');
  assert.equal(getEmailVerificationKeyStatus().configured, true);
  assert.equal(getEmailVerificationKeyStatus().productionReady, false);
});

test('production refuses missing, weak and known development keys, even with SMTP or encryption secrets', () => {
  process.env.NODE_ENV = 'production';
  process.env.SMTP_PASS = oldKey;
  process.env.SETTINGS_ENCRYPTION_KEY = newKey;
  for (const secret of ['', 'weak-key', 'longdao-local-email-verification-key']) {
    process.env.EMAIL_VERIFICATION_SECRET = secret;
    assert.equal(getEmailVerificationKeyStatus().configured, false);
    assert.equal(getEmailVerificationKeyStatus().productionReady, false);
    assert.throws(() => hashEmailVerificationValue(value), /EMAIL_VERIFICATION_SECRET_NOT_CONFIGURED/);
  }
});

test('dedicated keys are stable across SMTP password changes and independent instances', async () => {
  process.env.NODE_ENV = 'production';
  process.env.EMAIL_VERIFICATION_SECRET = newKey;
  const first = hashEmailVerificationValue(value);
  process.env.SMTP_PASS = 'a-different-mail-password';
  const second = await import('../apps/server/src/modules/auth/email-verification-keys.ts?second-instance');
  assert.equal(second.hashEmailVerificationValue(value), first);
  assert.equal(second.getEmailVerificationKeyStatus().productionReady, true);
  assert.ok(!JSON.stringify(getEmailVerificationKeyStatus()).includes(newKey));
});

test('rotation accepts unexpired old hashes but only issues hashes with the current key', () => {
  process.env.EMAIL_VERIFICATION_SECRET = oldKey;
  const oldHash = hashEmailVerificationValue(value);
  process.env.EMAIL_VERIFICATION_SECRET = newKey;
  process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET = oldKey;
  process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal(matchesEmailVerificationHash(oldHash, value, expiresAt()), true);
  assert.equal(hashEmailVerificationValue(value), createHmac('sha256', newKey).update(value).digest('hex'));
  assert.notEqual(hashEmailVerificationValue(value), oldHash);
});

test('previous keys require an explicit future deadline and cannot outlive the code window', () => {
  const oldHash = createHmac('sha256', oldKey).update(value).digest('hex');
  process.env.EMAIL_VERIFICATION_SECRET = newKey;
  process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET = oldKey;
  for (const until of ['', 'invalid', '2099-01-01T00:00:00', new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 1000).toISOString()]) {
    process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL = until;
    assert.equal(matchesEmailVerificationHash(oldHash, value, expiresAt()), false);
  }
});

test('production cannot explicitly re-enable the development default as a rotation key', () => {
  process.env.NODE_ENV = 'production';
  process.env.EMAIL_VERIFICATION_SECRET = newKey;
  process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET = 'longdao-local-email-verification-key';
  process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal(getEmailVerificationKeyStatus().previousKeyActive, false);
});

test('hashes remain bound to email, purpose and account context', () => {
  process.env.EMAIL_VERIFICATION_SECRET = newKey;
  const hash = hashEmailVerificationValue(value);
  for (const different of ['registration:other@example.test:123456', 'password_reset:member@example.test:123456', 'registration:member@example.test:654321']) {
    assert.equal(matchesEmailVerificationHash(hash, different, expiresAt()), false);
  }
  assert.equal(matchesEmailVerificationHash('not-a-hash', value, expiresAt()), false);
  assert.equal(matchesEmailVerificationHash(hash, value, new Date(Date.now() - 1000)), false);
});
