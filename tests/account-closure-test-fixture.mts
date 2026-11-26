import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function closureLedgerFixture() {
  const names = ['NODE_ENV','ACCOUNT_CLOSURE_LEDGER_REQUIRED','ACCOUNT_CLOSURE_LEDGER_DIR','ACCOUNT_CLOSURE_LEDGER_ID',
    'ACCOUNT_CLOSURE_LEDGER_SECRET','SETTINGS_ENCRYPTION_KEY','ACCOUNT_CLOSURE_ENABLED','ACCOUNT_LIFECYCLE_WORKER_ENABLED','ENABLE_WORKERS','ENABLE_VIDEO_DOWNLOADS'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const directory = await mkdtemp(join(tmpdir(), 'account-closure-fixture-'));
  process.env.NODE_ENV='test';process.env.ACCOUNT_CLOSURE_LEDGER_REQUIRED='true';
  process.env.ACCOUNT_CLOSURE_LEDGER_DIR=join(directory,'ledger');
  process.env.ACCOUNT_CLOSURE_LEDGER_ID=randomUUID();process.env.SETTINGS_ENCRYPTION_KEY=randomBytes(32).toString('base64url');
  delete process.env.ACCOUNT_CLOSURE_LEDGER_SECRET;
  function maintenance() {
    for (const name of ['ACCOUNT_CLOSURE_ENABLED','ACCOUNT_LIFECYCLE_WORKER_ENABLED','ENABLE_WORKERS','ENABLE_VIDEO_DOWNLOADS']) process.env[name]='false';
  }
  maintenance();
  return { directory, maintenance, id: process.env.ACCOUNT_CLOSURE_LEDGER_ID, restore: async () => {
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name]=previous[name]; }
    await rm(directory,{recursive:true,force:true});
  } };
}
