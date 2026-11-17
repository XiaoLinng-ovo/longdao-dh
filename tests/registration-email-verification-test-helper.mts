import { query } from '../apps/server/src/infrastructure/postgres.js';
import {
  hashRegistrationVerificationCode,
  normalizeRegistrationEmail,
  REGISTRATION_CODE_PURPOSE,
} from '../apps/server/src/modules/auth/email-verification.js';

const TEST_VERIFICATION_SECRET = 'integration-test-only-email-verification-secret';

export function useTestEmailVerificationSecret() {
  const previous = process.env.EMAIL_VERIFICATION_SECRET;
  process.env.EMAIL_VERIFICATION_SECRET = previous?.trim() || TEST_VERIFICATION_SECRET;
  return () => {
    if (previous === undefined) delete process.env.EMAIL_VERIFICATION_SECRET;
    else process.env.EMAIL_VERIFICATION_SECRET = previous;
  };
}

export async function createRegistrationVerificationCode(
  email: string,
  { code = '123456', expiresInSeconds = 600, attempts = 0, invitationId = null }: {
    code?: string;
    expiresInSeconds?: number;
    attempts?: number;
    invitationId?: string | null;
  } = {},
) {
  const normalizedEmail = normalizeRegistrationEmail(email);
  await query(
    `UPDATE registration_email_verification_codes
        SET consumed_at = now()
      WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL`,
    [normalizedEmail, REGISTRATION_CODE_PURPOSE],
  );
  await query(
    `INSERT INTO registration_email_verification_codes
      (email, purpose, code_hash, expires_at, attempts, invitation_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      normalizedEmail,
      REGISTRATION_CODE_PURPOSE,
      hashRegistrationVerificationCode(normalizedEmail, code),
      new Date(Date.now() + expiresInSeconds * 1000),
      attempts,
      invitationId,
    ],
  );
  return code;
}
