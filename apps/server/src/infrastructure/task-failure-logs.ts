import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { isDatabaseConfigured, query, withTransaction } from './postgres.js';
import { TaskFailureFiles } from './task-failure-files.js';
import { taskFailureRecord, type TaskFailureRecord } from './task-failure-record.js';

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback;
}

export function createTaskFailureFiles() {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  return new TaskFailureFiles({
    directory: process.env.TASK_FAILURE_LOG_DIR ? resolve(root, process.env.TASK_FAILURE_LOG_DIR) : resolve(root, 'logs/task-failures'),
    maxFileBytes: 5 * 1024 * 1024,
    maxTotalBytes: boundedInteger(process.env.TASK_FAILURE_LOG_MAX_MB, 50, 5, 1024) * 1024 * 1024,
    retentionDays: boundedInteger(process.env.TASK_FAILURE_LOG_RETENTION_DAYS, 30, 1, 365),
  });
}

let fallbackFiles: TaskFailureFiles | undefined;

// Never replace a business error with a logging error. Database entries are exported after restart too.
export async function recordTaskFailure(input: Parameters<typeof taskFailureRecord>[0]) {
  const record = taskFailureRecord(input);
  try {
    if (isDatabaseConfigured()) {
      await query(`INSERT INTO task_failure_logs(id,occurred_at,source,task_id,workspace_id,error_code,error_message,details)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [record.id, record.occurredAt, record.source, record.taskId, record.workspaceId ?? null,
        record.errorCode, record.errorMessage, JSON.stringify(record.details)]);
      return;
    }
  } catch { /* Fall back to local files if the database is unavailable. */ }
  try { await (fallbackFiles ??= createTaskFailureFiles()).append(record); }
  catch { console.error('[task-failure-logs] database and file persistence unavailable', JSON.stringify(record)); }
}

export async function exportTaskFailures(files: TaskFailureFiles, limit = 100) {
  if (!isDatabaseConfigured()) return 0;
  return withTransaction(async client => {
    const locked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('task-failure-file-export')) AS locked")).rows[0]?.locked;
    if (!locked) return 0;
    const rows = (await client.query<TaskFailureRecord>(`SELECT id,occurred_at::text AS "occurredAt",source,
      task_id AS "taskId",workspace_id AS "workspaceId",error_code AS "errorCode",error_message AS "errorMessage",details
      FROM task_failure_logs WHERE exported_at IS NULL ORDER BY occurred_at,id LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit])).rows;
    for (const row of rows) {
      await files.append(row);
      await client.query('UPDATE task_failure_logs SET exported_at=now() WHERE id=$1', [row.id]);
    }
    return rows.length;
  });
}

export function startTaskFailureLogging() {
  const files = createTaskFailureFiles();
  let pending: Promise<void> | undefined;
  let stopped = false;
  let reportedFailure = false;
  let nextCleanup = 0;
  const flush = () => {
    if (pending || stopped) return;
    pending = (async () => {
      await exportTaskFailures(files);
      if (Date.now() >= nextCleanup && isDatabaseConfigured()) {
        const days = boundedInteger(process.env.TASK_FAILURE_DB_RETENTION_DAYS, 90, 1, 3650);
        await query(`DELETE FROM task_failure_logs WHERE id IN (SELECT id FROM task_failure_logs
          WHERE exported_at IS NOT NULL AND occurred_at < now()-($1 * interval '1 day') LIMIT 1000)`, [days]);
        nextCleanup = Date.now() + 60 * 60_000;
      }
      reportedFailure = false;
    })().catch(() => {
      if (!reportedFailure) console.error('[task-failure-logs] export failed; pending database records will be retried');
      reportedFailure = true;
    }).finally(() => { pending = undefined; });
  };
  flush();
  const timer = setInterval(flush, 5000);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await pending;
    try { await exportTaskFailures(files); }
    catch { console.error('[task-failure-logs] final export failed; records retained in database'); }
  };
}
