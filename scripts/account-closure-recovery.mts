import { pathToFileURL } from 'node:url';
import { initializeClosureLedger } from '../apps/server/src/infrastructure/account-closure-ledger.ts';
import { inspectClosureRecovery } from '../apps/server/src/infrastructure/account-closure-access.ts';
import { replayAccountClosures, assertRecoveryMaintenanceMode } from '../apps/server/src/modules/account-closure-recovery.ts';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';

export async function runAccountRecovery(args: string[]) {
  if (!args.length || (args.length === 1 && args[0] === 'inspect')) return inspectClosureRecovery();
  const [command, ...options] = args;
  const ledger = options.find(value => value.startsWith('--confirm-ledger='))?.slice('--confirm-ledger='.length);
  if (!ledger || ledger !== process.env.ACCOUNT_CLOSURE_LEDGER_ID || !options.includes('--apply')) throw Error('EXPLICIT_LEDGER_CONFIRMATION_REQUIRED');
  assertRecoveryMaintenanceMode();
  if (command === 'init' && options.length === 2) {
    const result = await initializeClosureLedger();
    return { status: 'initialized-not-bound', ledgerId: result.id, ledgerVersion: result.version,
      keyDerivation: result.version === 2 ? result.keyDerivation : 'legacy-dedicated-v1', sequence: 0, databaseChanged: false };
  }
  if (command === 'replay' && options.length === 3) {
    const target = options.find(value => value.startsWith('--database='))?.slice('--database='.length);
    if (!target || target !== decodeURIComponent(new URL(process.env.DATABASE_URL ?? '').pathname.slice(1))) throw Error('EXPLICIT_DATABASE_CONFIRMATION_REQUIRED');
    return { status: 'replayed-not-released', ...await replayAccountClosures(ledger) };
  }
  throw Error('UNSUPPORTED_RECOVERY_ARGUMENTS');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runAccountRecovery(process.argv.slice(2));
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...result, deploymentPerformed: false }, null, 2));
    if (result.status === 'blocked') process.exitCode = 2;
  } catch {
    console.error('ACCOUNT_RECOVERY_FAILED: verify maintenance mode, exact database/ledger confirmation, migration and independent ledger availability. No mail or generation was submitted.');
    process.exitCode = 1;
  } finally { await closeDatabase(); }
}
