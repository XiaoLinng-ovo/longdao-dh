import { query } from '../../infrastructure/postgres.js';

export type AuditRetentionCleanupResult = {
  deleted: number;
};

/**
 * Applies each workspace's audit retention setting. The query only deletes
 * rows older than the configured window and keeps a bounded single sweep.
 */
export async function cleanupExpiredAuditLogs(limit = 1000): Promise<AuditRetentionCleanupResult> {
  const normalizedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(10_000, Math.floor(limit))) : 1000;
  const result = await query<{ id: string }>(
    `WITH retention AS (
       SELECT workspace_id,
              greatest(30, least(3650, coalesce((values->>'auditRetentionDays')::int, 180))) AS days
         FROM workspace_settings
        WHERE section='security'
     ), expired AS (
       SELECT al.id
         FROM audit_logs al
         JOIN retention r ON r.workspace_id = al.workspace_id
        WHERE al.created_at < now() - make_interval(days => r.days)
        ORDER BY al.created_at ASC
        LIMIT $1
     )
     DELETE FROM audit_logs al
      USING expired
      WHERE al.id = expired.id
      RETURNING al.id`,
    [normalizedLimit],
  );
  return { deleted: result?.rowCount ?? 0 };
}
