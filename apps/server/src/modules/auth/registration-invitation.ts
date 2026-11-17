import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export type RegistrationInvitationResolution =
  | { kind: 'not_provided' }
  | { kind: 'required' }
  | { kind: 'invalid' }
  | { kind: 'valid'; id: string };

export function registrationInvitationRequired() {
  return process.env.NODE_ENV === 'production' || process.env.BILLING_INVITE_ONLY === 'true';
}

export async function resolveRegistrationInvitation(
  client: PoolClient,
  email: string,
  invitationCode: string,
): Promise<RegistrationInvitationResolution> {
  const code = invitationCode.trim();
  if (!code) return registrationInvitationRequired() ? { kind: 'required' } : { kind: 'not_provided' };

  const tokenHash = createHash('sha256').update(code).digest('hex');
  const invitation = await client.query<{ id: string }>(
    `SELECT id
       FROM billing_invitations
      WHERE lower(email) = lower($1)
        AND token_hash = $2
        AND used_at IS NULL
        AND expires_at > now()
      LIMIT 1
      FOR UPDATE`,
    [email, tokenHash],
  );
  return invitation.rows[0] ? { kind: 'valid', id: invitation.rows[0].id } : { kind: 'invalid' };
}
