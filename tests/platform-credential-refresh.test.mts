import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { refreshExpiringPlatformCredentials } from '../apps/server/src/modules/platform-credential-refresh.ts';

type DatabaseFixture = {
  organizationId: string;
  workspaceId: string;
  sourcePlatformId: string;
  platformCode: string;
  cleanup: () => Promise<void>;
};

async function createDatabaseFixture(): Promise<DatabaseFixture> {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const client = await pool.connect();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const sourcePlatformId = randomUUID();
  const platformCode = `credential-refresh-test-${randomUUID()}`;

  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO organizations (id, name) VALUES ($1, $2)`,
      [organizationId, `credential-refresh-org-${randomUUID()}`],
    );
    await client.query(
      `INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, $3)`,
      [workspaceId, organizationId, `credential-refresh-workspace-${randomUUID()}`],
    );
    await client.query(
      `INSERT INTO source_platforms (id, code, name, status) VALUES ($1, $2, $3, 'active')`,
      [sourcePlatformId, platformCode, `credential-refresh-platform-${randomUUID()}`],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    client.release();
    throw error;
  }
  client.release();

  return {
    organizationId,
    workspaceId,
    sourcePlatformId,
    platformCode,
    async cleanup() {
      const cleanupClient = await pool.connect();
      try {
        await cleanupClient.query('BEGIN');
        await cleanupClient.query('DELETE FROM platform_connections WHERE workspace_id = $1', [workspaceId]);
        await cleanupClient.query('DELETE FROM source_platforms WHERE id = $1', [sourcePlatformId]);
        await cleanupClient.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
        await cleanupClient.query('DELETE FROM organizations WHERE id = $1', [organizationId]);
        await cleanupClient.query('COMMIT');
      } catch (error) {
        await cleanupClient.query('ROLLBACK');
        throw error;
      } finally {
        cleanupClient.release();
      }
    },
  };
}

async function withDatabaseFixture<T>(fn: (fixture: DatabaseFixture) => Promise<T>): Promise<T> {
  const fixture = await createDatabaseFixture();
  try {
    return await fn(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function withDefaultRefreshEnvironment<T>(fn: () => Promise<T>): Promise<T> {
  const previousAhead = process.env.PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES;
  const previousTtl = process.env.PLATFORM_CREDENTIAL_REFRESH_TTL_MINUTES;
  delete process.env.PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES;
  delete process.env.PLATFORM_CREDENTIAL_REFRESH_TTL_MINUTES;

  try {
    return await fn();
  } finally {
    if (previousAhead === undefined) delete process.env.PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES;
    else process.env.PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES = previousAhead;
    if (previousTtl === undefined) delete process.env.PLATFORM_CREDENTIAL_REFRESH_TTL_MINUTES;
    else process.env.PLATFORM_CREDENTIAL_REFRESH_TTL_MINUTES = previousTtl;
  }
}

async function insertConnection(
  fixture: DatabaseFixture,
  values: {
    expiresAt: string;
    status?: string;
    authState?: string;
    lastError?: string | null;
    metadata?: Record<string, unknown>;
  },
) {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const result = await pool.query(
    `INSERT INTO platform_connections
       (workspace_id, source_platform_id, platform_code, display_name, status, auth_state, credential_expires_at, last_error, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9::jsonb)
     RETURNING id`,
    [
      fixture.workspaceId,
      fixture.sourcePlatformId,
      fixture.platformCode,
      `credential-refresh-connection-${randomUUID()}`,
      values.status ?? 'active',
      values.authState ?? 'authorized',
      values.expiresAt,
      values.lastError ?? null,
      JSON.stringify(values.metadata ?? {}),
    ],
  );
  return result.rows[0].id as string;
}

async function readConnection(id: string) {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const result = await pool.query(
    `SELECT status,
            auth_state AS "authState",
            last_error AS "lastError",
            credential_expires_at AS "credentialExpiresAt",
            metadata,
            updated_at AS "updatedAt"
       FROM platform_connections
      WHERE id = $1`,
    [id],
  );
  return result.rows[0];
}

after(async () => {
  await closeDatabase();
});

test(
  '即将过期凭据成功刷新并续期',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withDefaultRefreshEnvironment(() => withDatabaseFixture(async (fixture) => {
      const now = new Date('2026-09-20T00:00:00.000Z');
      const connectionId = await insertConnection(fixture, {
        expiresAt: '2026-09-20T01:59:59.000Z',
        lastError: 'old refresh error',
        metadata: { preserved: true },
      });
      const refreshedPlatformCodes: string[] = [];

      const result = await refreshExpiringPlatformCredentials(20, {
        now,
        getAdapter(platformCode) {
          refreshedPlatformCodes.push(platformCode);
          return {
            async refreshAuthorization() {
              return 'refreshed' as const;
            },
          };
        },
      });

      assert.deepEqual(result, { scanned: 1, refreshed: 1, failed: 0, skipped: 0 });
      assert.deepEqual(refreshedPlatformCodes, [fixture.platformCode]);

      const row = await readConnection(connectionId);
      assert.equal(row.status, 'active');
      assert.equal(row.authState, 'authorized');
      assert.equal(row.lastError, null);
      assert.equal(new Date(row.credentialExpiresAt).toISOString(), '2026-09-20T12:00:00.000Z');
      assert.equal(row.metadata.preserved, true);
      assert.equal(row.metadata.lastCredentialRefreshAt, '2026-09-20T00:00:00.000Z');
      assert.equal(new Date(row.updatedAt).toISOString(), '2026-09-20T00:00:00.000Z');
    }));
  },
);

test(
  '刷新失败时记录 refresh_failed 和脱敏错误且继续处理本批',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withDefaultRefreshEnvironment(() => withDatabaseFixture(async (fixture) => {
      const now = new Date('2026-09-20T00:00:00.000Z');
      const failedConnectionId = await insertConnection(fixture, {
        expiresAt: '2026-09-20T00:15:00.000Z',
      });
      const successfulConnectionId = await insertConnection(fixture, {
        expiresAt: '2026-09-20T00:30:00.000Z',
      });

      let adapterCalls = 0;
      const result = await refreshExpiringPlatformCredentials(20, {
        now,
        getAdapter() {
          adapterCalls += 1;
          const shouldFail = adapterCalls === 1;
          return {
            async refreshAuthorization() {
              if (!shouldFail) return 'refreshed' as const;
              throw new Error('refresh failed: refresh_token=super-secret-token; Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature');
            },
          };
        },
      });

      assert.deepEqual(result, { scanned: 2, refreshed: 1, failed: 1, skipped: 0 });

      const failedRow = await readConnection(failedConnectionId);
      assert.equal(failedRow.status, 'active');
      assert.equal(failedRow.authState, 'refresh_failed');
      assert.match(failedRow.lastError, /\[REDACTED\]/);
      assert.doesNotMatch(failedRow.lastError, /super-secret-token/);
      assert.doesNotMatch(failedRow.lastError, /eyJhbGciOiJIUzI1NiJ9/);
      assert.equal(new Date(failedRow.updatedAt).toISOString(), '2026-09-20T00:00:00.000Z');

      const successfulRow = await readConnection(successfulConnectionId);
      assert.equal(successfulRow.authState, 'authorized');
      assert.equal(successfulRow.lastError, null);
      assert.equal(new Date(successfulRow.credentialExpiresAt).toISOString(), '2026-09-20T12:00:00.000Z');
      assert.equal(successfulRow.metadata.lastCredentialRefreshAt, '2026-09-20T00:00:00.000Z');
    }));
  },
);

test(
  '未进入提前刷新窗口的连接不处理',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withDefaultRefreshEnvironment(() => withDatabaseFixture(async (fixture) => {
      const now = new Date('2026-09-20T00:00:00.000Z');
      const connectionId = await insertConnection(fixture, {
        expiresAt: '2026-09-20T02:01:00.000Z',
        metadata: { untouched: true },
      });
      let adapterCalls = 0;

      const result = await refreshExpiringPlatformCredentials(20, {
        now,
        getAdapter() {
          adapterCalls += 1;
          return {
            async refreshAuthorization() {
              return 'refreshed' as const;
            },
          };
        },
      });

      assert.deepEqual(result, { scanned: 0, refreshed: 0, failed: 0, skipped: 0 });
      assert.equal(adapterCalls, 0);

      const row = await readConnection(connectionId);
      assert.equal(row.status, 'active');
      assert.equal(row.authState, 'authorized');
      assert.equal(row.lastError, null);
      assert.equal(new Date(row.credentialExpiresAt).toISOString(), '2026-09-20T02:01:00.000Z');
      assert.deepEqual(row.metadata, { untouched: true });
    }));
  },
);

