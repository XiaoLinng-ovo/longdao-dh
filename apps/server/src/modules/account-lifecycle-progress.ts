import type { PoolClient } from 'pg';

export async function ensureCleanupReviews(client: PoolClient, userId: string) {
  await client.query(
    "INSERT INTO account_cleanup_reviews(user_id,scope) SELECT $1,s FROM unnest(ARRAY['historical_logs','external_records','backups']) s ON CONFLICT DO NOTHING", [userId]);
}

export async function closureProgress(client: PoolClient, jobId: string) {
  return (await closureProgressList(client,jobId))[0]??null;
}

export async function closureProgressList(client: PoolClient, jobId: string | null = null) {
  const results = (await client.query(
    `SELECT j.id,u.lifecycle_status AS status,j.status AS "jobStatus",j.revision,
      EXISTS(SELECT 1 FROM audit_logs a WHERE a.action='account.identity.cleaned'
        AND a.resource_type='user' AND a.resource_id=u.id AND a.details->>'version'='1') AS "onlineComplete",
      (SELECT count(*)::int FROM account_cleanup_reviews r WHERE r.user_id=u.id AND r.status='pending') AS "manualPending",
      (SELECT count(*)::int FROM account_cleanup_reviews r WHERE r.user_id=u.id) AS "manualTotal",
      COALESCE((SELECT jsonb_agg(n ORDER BY n.state) FROM
        (SELECT notification_state AS state,count(*)::int AS count FROM account_lifecycle_jobs
          WHERE kind='notification' AND user_id=u.id GROUP BY notification_state) n),'[]'::jsonb) AS notifications
      FROM account_lifecycle_jobs j JOIN users u ON u.id=j.user_id
      WHERE ($1::uuid IS NULL OR j.id=$1) AND j.kind='closure' ORDER BY j.created_at DESC,j.id LIMIT 100`, [jobId])).rows;
  return results.map(result=>({id: result.id, status: result.status, revision: result.revision,
    cleanup: result.onlineComplete ? 'complete' : result.status === 'closed' ? 'unverified' : result.jobStatus === 'failed' ? 'failed' : 'pending',
    manual: {pending: result.manualPending, total: result.manualTotal}, notifications:result.notifications}));
}
