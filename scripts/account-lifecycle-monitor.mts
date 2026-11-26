import { pathToFileURL } from 'node:url';
import { getPool, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { inspectAccountLifecycle } from './account-lifecycle-release-check.mts';
import { inspectClosureRecovery } from '../apps/server/src/infrastructure/account-closure-access.ts';

export function lifecycleAlerts(database: {blockers: string[];counts: Record<string,unknown>}, recovery: {blockers:string[]}) {
  const alerts = [...new Set([...database.blockers, ...recovery.blockers])];
  for (const name of ['failedJobs','overdueJobs','uncertainNotifications','staleNotificationSubmissions']) {
    if (Number(database.counts[name] ?? 0) > 0) alerts.push('ACCOUNT_ALERT_'+name);
  }
  return alerts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 2) throw Error('NO_ARGUMENTS_SUPPORTED');
    const pool=getPool();if(!pool)throw Error('DATABASE_REQUIRED');
    const database=await inspectAccountLifecycle(pool),recovery=await inspectClosureRecovery();
    const alerts=lifecycleAlerts(database,recovery);
    console.log(JSON.stringify({checkedAt:new Date().toISOString(),status:alerts.length?'attention':'healthy',alerts,
      mailSent:false,tasksRetried:false,externalChannelVerified:false},null,2));
    process.exitCode=alerts.length?2:0;
  } catch { console.error('ACCOUNT_MONITOR_FAILED: read-only check unavailable.');process.exitCode=1; }
  finally { await closeDatabase(); }
}
