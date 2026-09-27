import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit } from '../../infrastructure/http.js';

const ALGORITHM = 'aes-256-gcm';

export const allowedSecretKeys = [
  'juliang_baiying.access_token',
  'doubao_search.api_key',
  'douyin_marketing.app_id',
  'douyin_marketing.secret',
  'douyin_marketing.access_token',
] as const;
export type AllowedSecretKey = (typeof allowedSecretKeys)[number];

function encryptionKey(): Buffer {
  const configured = process.env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (!configured && process.env.NODE_ENV === 'production') {
    throw new Error('SETTINGS_ENCRYPTION_KEY is required in production');
  }
  return createHash('sha256')
    .update(configured || 'longdao-local-development-settings-key')
    .digest();
}

export function maskSecret(value: string): string {
  const normalized = value.trim();
  if (!normalized) return '';
  if (normalized.length <= 8) return '****';
  return `${normalized.slice(0, 4)}****${normalized.slice(-4)}`;
}

export function encryptSecret(value: string): { ciphertext: string; iv: string; authTag: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptSecret(input: { ciphertext: string; iv: string; authTag: string }): string {
  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), Buffer.from(input.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(input.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(input.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export type SecretStatus = {
  configured: boolean;
  maskedValue: string;
  updatedAt: string | null;
};

export async function getWorkspaceSecretStatuses(
  workspaceId: string,
  keys: readonly AllowedSecretKey[],
): Promise<Record<AllowedSecretKey, SecretStatus>> {
  const result = await query<{ secretKey: AllowedSecretKey; maskedValue: string; updatedAt: string }>(
    `SELECT secret_key AS "secretKey", masked_value AS "maskedValue", updated_at::text AS "updatedAt"
       FROM workspace_secrets
      WHERE workspace_id=$1 AND secret_key = ANY($2::text[])`,
    [workspaceId, keys],
  );
  const found = new Map((result?.rows ?? []).map((row) => [row.secretKey, row]));
  return Object.fromEntries(keys.map((key) => {
    const row = found.get(key);
    return [key, {
      configured: Boolean(row),
      maskedValue: row?.maskedValue ?? '',
      updatedAt: row?.updatedAt ?? null,
    }];
  })) as Record<AllowedSecretKey, SecretStatus>;
}

export async function resolveWorkspaceSecret(
  workspaceId: string,
  key: AllowedSecretKey,
): Promise<string | null> {
  const result = await query<{ ciphertext: string; iv: string; authTag: string }>(
    `SELECT ciphertext, iv, auth_tag AS "authTag"
       FROM workspace_secrets
      WHERE workspace_id=$1 AND secret_key=$2`,
    [workspaceId, key],
  );
  const row = result?.rows[0];
  if (!row) return null;
  return decryptSecret(row);
}

export async function saveWorkspaceSecrets(input: {
  workspaceId: string;
  actorUserId: string;
  requestId: string;
  secrets: Partial<Record<AllowedSecretKey, string>>;
}): Promise<void> {
  await withTransaction(async (client) => {
    for (const [key, value] of Object.entries(input.secrets) as Array<[AllowedSecretKey, string]>) {
      if (!(allowedSecretKeys as readonly string[]).includes(key)) throw new Error('INVALID_SECRET_KEY');
      const normalized = value.trim();
      if (!normalized) continue;
      const encrypted = encryptSecret(normalized);
      const row = await client.query<{ id: string }>(
        `INSERT INTO workspace_secrets(workspace_id, secret_key, ciphertext, iv, auth_tag, masked_value, updated_by)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (workspace_id, secret_key)
         DO UPDATE SET
           ciphertext=EXCLUDED.ciphertext,
           iv=EXCLUDED.iv,
           auth_tag=EXCLUDED.auth_tag,
           masked_value=EXCLUDED.masked_value,
           updated_by=EXCLUDED.updated_by,
           updated_at=now()
         RETURNING id`,
        [
          input.workspaceId,
          key,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.authTag,
          maskSecret(normalized),
          input.actorUserId,
        ],
      );
      await audit(client, input.workspaceId, input.actorUserId, 'settings.secret.update', 'workspace_secret', row.rows[0].id, input.requestId);
    }
  });
}
