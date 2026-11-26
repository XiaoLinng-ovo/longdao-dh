import { createHmac, timingSafeEqual } from 'node:crypto';

const DEVELOPMENT_KEY = 'longdao-local-email-verification-key';

function currentKey() {
  const dedicated = process.env.EMAIL_VERIFICATION_SECRET?.trim() ?? '';
  if (process.env.NODE_ENV === 'production') {
    return dedicated !== DEVELOPMENT_KEY && Buffer.byteLength(dedicated) >= 32 ? dedicated : '';
  }
  return dedicated || process.env.SMTP_PASS?.trim() || process.env.SETTINGS_ENCRYPTION_KEY?.trim() || DEVELOPMENT_KEY;
}

function previousKey() {
  const secret = process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET?.trim() ?? '';
  const deadline = process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL?.trim() ?? '';
  const until = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(deadline) ? Date.parse(deadline) : NaN;
  if (!secret || !Number.isFinite(until) || until <= Date.now()) return undefined;
  if (process.env.NODE_ENV === 'production' && secret === DEVELOPMENT_KEY) return undefined;
  return { secret, until };
}

export function getEmailVerificationKeyStatus() {
  const dedicated = process.env.EMAIL_VERIFICATION_SECRET?.trim() ?? '';
  return {
    configured: Boolean(currentKey()),
    dedicatedConfigured: Boolean(dedicated),
    productionReady: dedicated !== DEVELOPMENT_KEY && Buffer.byteLength(dedicated) >= 32,
    source: dedicated ? 'dedicated' : process.env.NODE_ENV === 'production' ? 'none'
      : process.env.SMTP_PASS?.trim() ? 'legacy-smtp'
      : process.env.SETTINGS_ENCRYPTION_KEY?.trim() ? 'legacy-settings' : 'development',
    previousKeyActive: Boolean(previousKey()),
  };
}

export function hashEmailVerificationValue(value: string) {
  const secret = currentKey();
  if (!secret) throw new Error('EMAIL_VERIFICATION_SECRET_NOT_CONFIGURED');
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function matchesEmailVerificationHash(expectedHex: string, value: string, expiresAt: Date) {
  if (!/^[a-f0-9]{64}$/i.test(expectedHex) || !currentKey() || !(new Date(expiresAt).getTime() > Date.now())) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const previous = previousKey();
  const keys = [currentKey()];
  // An old key is verification-only and cannot extend the original code lifetime.
  if (previous && new Date(expiresAt).getTime() <= previous.until) keys.push(previous.secret);
  let matched = false;
  for (const key of keys) {
    const actual = createHmac('sha256', key).update(value).digest();
    matched = timingSafeEqual(expected, actual) || matched;
  }
  return matched;
}
