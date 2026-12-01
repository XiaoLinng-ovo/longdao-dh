import type { PoolClient } from 'pg';

import { getPlatformAdapter } from '../infrastructure/platform-adapters/index.js';
import type { PlatformAdapter } from '../infrastructure/platform-adapters/types.js';
import { withTransaction } from '../infrastructure/postgres.js';

export type PlatformCredentialRefreshResult = {
  scanned: number;
  refreshed: number;
  failed: number;
  skipped: number;
};

export type PlatformCredentialRefreshDependencies = {
  getAdapter?: (platformCode: string) => Pick<PlatformAdapter, 'refreshAuthorization'>;
  now?: Date;
};

type LockedPlatformConnection = {
  id: string;
  platformCode: string;
};

const DEFAULT_REFRESH_AHEAD_MINUTES = 120;
const DEFAULT_REFRESH_TTL_MINUTES = 720;
const SENSITIVE_KEY_PATTERN = '(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|client[_-]?secret|authorization|password|secret|token)';

function readRefreshAheadMinutes(): number {
  const value = Number(process.env.PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_REFRESH_AHEAD_MINUTES;
}

function readRefreshTtlMinutes(): number {
  const value = Number(process.env.PLATFORM_CREDENTIAL_REFRESH_TTL_MINUTES);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_REFRESH_TTL_MINUTES;
}

/**
 * Converts an adapter error into bounded, non-secret diagnostic text. Known
 * credential fields are redacted before the value can be persisted.
 */
function sanitizeRefreshError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const assignment = new RegExp(
    `((?:["']?)(?:${SENSITIVE_KEY_PATTERN})(?:["']?)\\s*[:=]\\s*)(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s,;&}\\]]+)`,
    'gi',
  );

  return raw
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3')
    .replace(
      /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[^"'\s,;&}]+/gi,
      '$1[REDACTED]',
    )
    .replace(assignment, '$1[REDACTED]')
    .replace(
      /\b((?:access|refresh|id|session)\s+token|api\s+key|client\s+secret|token|secret)\b\s+[^\s,;&}]+/gi,
      '$1=[REDACTED]',
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000) || 'Credential refresh failed';
}

/**
 * Refreshes platform authorizations that are close to expiry.
 *
 * The scan and all updates run in one transaction. FOR UPDATE SKIP LOCKED
 * claims only the selected rows, so concurrent workers skip work already
 * owned by another process while adapter failures are isolated per row.
 */
export async function refreshExpiringPlatformCredentials(
  limit = 20,
  deps: PlatformCredentialRefreshDependencies = {},
): Promise<PlatformCredentialRefreshResult> {
  const normalizedLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (normalizedLimit === 0) return { scanned: 0, refreshed: 0, failed: 0, skipped: 0 };

  const refreshAheadMinutes = readRefreshAheadMinutes();
  const refreshTtlMinutes = readRefreshTtlMinutes();
  const referenceNow = deps.now ? new Date(deps.now.getTime()) : new Date();
  const refreshCutoff = new Date(referenceNow.getTime() + refreshAheadMinutes * 60_000);
  const nextExpiry = new Date(referenceNow.getTime() + refreshTtlMinutes * 60_000);
  const refreshTimestamp = referenceNow.toISOString();
  const adapterFor = deps.getAdapter ?? getPlatformAdapter;

  return withTransaction(async (client: PoolClient) => {
    const locked = await client.query<LockedPlatformConnection>(
      `SELECT id, platform_code AS "platformCode"
         FROM platform_connections
        WHERE status = 'active'
          AND platform_code <> 'buyin_selected_alliance'
          AND auth_state = 'authorized'
          AND credential_expires_at IS NOT NULL
          AND credential_expires_at <= $1::timestamptz
        ORDER BY credential_expires_at ASC, id ASC
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [refreshCutoff, normalizedLimit],
    );

    const rows = locked.rows ?? [];
    const result: PlatformCredentialRefreshResult = {
      scanned: rows.length,
      refreshed: 0,
      failed: 0,
      skipped: 0,
    };

    for (const connection of rows) {
      try {
        const adapter = adapterFor(connection.platformCode);
        const outcome = await adapter.refreshAuthorization();
        if (outcome !== 'refreshed') {
          result.skipped += 1;
          continue;
        }

        await client.query(
          `UPDATE platform_connections
              SET auth_state = 'authorized',
                  status = 'active',
                  last_error = NULL,
                  credential_expires_at = $2::timestamptz,
                  metadata = COALESCE(metadata, '{}'::jsonb) ||
                    jsonb_build_object('lastCredentialRefreshAt', $3::text),
                  updated_at = $4::timestamptz
            WHERE id = $1`,
          [connection.id, nextExpiry, refreshTimestamp, refreshTimestamp],
        );
        result.refreshed += 1;
      } catch (error) {
        result.failed += 1;
        await client.query(
          `UPDATE platform_connections
              SET auth_state = 'refresh_failed',
                  last_error = $2,
                  updated_at = $3::timestamptz
            WHERE id = $1`,
          [connection.id, sanitizeRefreshError(error), refreshTimestamp],
        );
      }
    }

    return result;
  });
}


