import type { PoolClient } from 'pg';
import { query } from './postgres.js';
import { appendClosureEvent, emptyLedgerHead, ledgerFailure, readClosureLedger, type ClosureLedger, type ClosureEvent } from './account-closure-ledger.js';
import { HttpError } from './http.js';

type Client = Pick<PoolClient, 'query'>;
async function run(client: Client | undefined, sql: string, values: unknown[] = []) {
  const result = client ? await client.query(sql, values) : await query(sql, values);
  if (!result) ledgerFailure();
  return result;
}

export async function validateLedgerAnchor(ledger: ClosureLedger, client?: Client, allowUnbound = false) {
  try {
    const state = (await run(client, 'SELECT ledger_id,sequence,head FROM account_closure_ledger_state WHERE singleton')).rows[0];
    if (!state) { if (allowUnbound) return 0; return ledgerFailure(); }
    if (state.ledger_id !== ledger.id || state.sequence > ledger.events.length
      || state.head !== (state.sequence === 0 ? emptyLedgerHead : ledger.events[state.sequence - 1]?.hash)) ledgerFailure();
    return state.sequence as number;
  } catch { return ledgerFailure(); }
}

export async function saveLedgerAnchor(client: Client, ledger: ClosureLedger) {
  await run(client, `INSERT INTO account_closure_ledger_state(singleton,ledger_id,sequence,head) VALUES(true,$1,$2,$3)
    ON CONFLICT(singleton) DO UPDATE SET ledger_id=EXCLUDED.ledger_id,sequence=EXCLUDED.sequence,head=EXCLUDED.head,updated_at=now()`,
    [ledger.id, ledger.events.length, ledger.events.at(-1)?.hash ?? emptyLedgerHead]);
}

export async function assertClosureLedgerAccess(userId: string, client?: Client) {
  const ledger = await readClosureLedger();
  if (!ledger) return;
  await validateLedgerAnchor(ledger, client);
  if (ledger.events.some(event => event.userId === userId)) throw new HttpError(403, 'ACCOUNT_CLOSED', '账号已注销或正在注销');
}

export async function assertRestoreTaskAccess(taskId: string, client?: Client) {
  const ledger = await readClosureLedger();
  if (!ledger) return;
  await validateLedgerAnchor(ledger, client);
  const task = (await run(client, `SELECT t.created_by,q.task_id FROM generation_tasks t
    LEFT JOIN account_restore_quarantined_tasks q ON q.task_id=t.id WHERE t.id=$1`, [taskId])).rows[0];
  if (task?.task_id) throw new HttpError(403, 'ACCOUNT_RESTORE_TASK_QUARANTINED', '备份恢复后的历史任务已隔离，请先人工核对，不会自动重跑');
  if (task?.created_by && ledger.events.some(event => event.userId === task.created_by)) throw new HttpError(403, 'ACCOUNT_CLOSED', '任务创建账号已注销，停止后续处理');
}

// The external intent is durable before DB commit. On an ambiguous commit, access stays denied until replay.
export async function recordClosureEvent(client: Client, userId: string, jobId: string, kind: ClosureEvent['kind']) {
  const before = await readClosureLedger();
  if (!before) return;
  if (await validateLedgerAnchor(before, client) !== before.events.length) ledgerFailure();
  const ledger = await appendClosureEvent(userId, jobId, kind);
  if (!ledger) ledgerFailure();
  await saveLedgerAnchor(client, ledger);
}

export async function assertClosureRecoveryReady() {
  const ledger = await readClosureLedger();
  if (!ledger) return;
  if (await validateLedgerAnchor(ledger) !== ledger.events.length) ledgerFailure();
  const ids = [...new Set(ledger.events.map(event => event.userId))];
  const inconsistent = await run(undefined, `SELECT 1 FROM users u WHERE
    (u.id=ANY($1::uuid[]) AND (u.lifecycle_status='active'
      OR EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL)
      OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.status<>'removed')
      OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)))
    OR (u.lifecycle_status<>'active' AND NOT(u.id=ANY($1::uuid[]))) LIMIT 1`, [ids]);
  if (inconsistent.rowCount) ledgerFailure();
}

export async function inspectClosureRecovery(client?: Client) {
  try {
    const ready = (await run(client, "SELECT to_regclass('commerce.account_closure_ledger_state') IS NOT NULL AND to_regclass('commerce.account_restore_quarantined_tasks') IS NOT NULL AS ready")).rows[0].ready;
    const ledger = await readClosureLedger();
    if (!ledger) return { status: 'blocked', blockers: ['ACCOUNT_CLOSURE_LEDGER_REQUIRED', ...(!ready ? ['ACCOUNT_CLOSURE_RECOVERY_MIGRATION_REQUIRED'] : [])] };
    if (!ready) return { status: 'blocked', blockers: ['ACCOUNT_CLOSURE_RECOVERY_MIGRATION_REQUIRED'] };
    const sequence = await validateLedgerAnchor(ledger, client, true);
    const bound = (await run(client, 'SELECT 1 FROM account_closure_ledger_state WHERE singleton')).rowCount;
    const ids = [...new Set(ledger.events.map(event => event.userId))];
    const counts = (await run(client, `SELECT
      (SELECT count(*)::int FROM users WHERE lifecycle_status<>'active' AND NOT(id=ANY($1::uuid[]))) AS unrecorded,
      (SELECT count(*)::int FROM users u WHERE id=ANY($1::uuid[]) AND (lifecycle_status='active'
        OR EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL)
        OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.status<>'removed')
        OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id))) AS inconsistent,
      (SELECT count(*)::int FROM account_restore_quarantined_tasks) AS quarantinedTasks,
      (SELECT count(*)::int FROM unnest($1::uuid[]) x(id) WHERE NOT EXISTS(SELECT 1 FROM users u WHERE u.id=x.id)) AS missingUsers`, [ids])).rows[0];
    const blockers: string[] = [];
    if (!bound || sequence !== ledger.events.length || counts.unrecorded || counts.inconsistent) blockers.push('ACCOUNT_CLOSURE_REPLAY_REQUIRED');
    return { status: blockers.length ? 'blocked' : 'recovery-check-passed', blockers, ledgerId: ledger.id,
      ledgerVersion: ledger.version, keyDerivation: ledger.version === 2 ? ledger.keyDerivation : 'legacy-dedicated-v1',
      externalSequence: ledger.events.length, databaseSequence: sequence, counts, independentBackupVerified: false, restoreDrillVerified: false };
  } catch { return { status: 'blocked', blockers: ['ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'] }; }
}
