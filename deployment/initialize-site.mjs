import { lstat } from 'node:fs/promises';
import { closeDatabase, withTransaction } from './apps/server/dist/infrastructure/postgres.js';
import { initializeClosureLedger, readClosureLedger } from './apps/server/dist/infrastructure/account-closure-ledger.js';
import { saveLedgerAnchor, validateLedgerAnchor } from './apps/server/dist/infrastructure/account-closure-access.js';
import { getObjectStorage } from './apps/server/dist/infrastructure/storage.js';

const seedAdminId = '30000000-0000-0000-0000-000000000001';
const seedWorkspaceId = '20000000-0000-0000-0000-000000000001';
const seedBrandId = '50000000-0000-0000-0000-000000000001';

try {
  await withTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(86718672)');
    const anchor = await client.query('SELECT 1 FROM account_closure_ledger_state WHERE singleton');
    if (anchor.rowCount) {
      const ledger = await readClosureLedger();
      if (!ledger) throw new Error('ACCOUNT_CLOSURE_LEDGER_REQUIRED');
      await validateLedgerAnchor(ledger, client);
      return;
    }

    const users = await client.query('SELECT 1 FROM users WHERE id<>$1 LIMIT 1', [seedAdminId]);
    if (users.rowCount) throw new Error('INITIALIZATION_REQUIRES_AN_EMPTY_SITE');
    await client.query('UPDATE users SET password_hash=NULL WHERE id=$1 AND email=$2',
      [seedAdminId, 'admin@longdao.local']);
    await client.query(`DELETE FROM video_materials WHERE workspace_id=$1 AND asset_id IN
      (SELECT id FROM assets WHERE workspace_id=$1 AND bucket='longdao-media' AND object_key LIKE 'demo/videos/%')`, [seedWorkspaceId]);
    await client.query("DELETE FROM assets WHERE workspace_id=$1 AND bucket='longdao-media' AND object_key LIKE 'demo/videos/%'", [seedWorkspaceId]);
    await client.query("DELETE FROM products WHERE workspace_id=$1 AND metadata->>'source'='initial-seed'", [seedWorkspaceId]);
    await client.query('DELETE FROM workspace_brands WHERE workspace_id=$1 AND brand_id=$2', [seedWorkspaceId, seedBrandId]);
    await client.query("DELETE FROM brands WHERE id=$1 AND metadata->>'source'='initial-seed'", [seedBrandId]);

    const existingLedger = await lstat(process.env.ACCOUNT_CLOSURE_LEDGER_DIR).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const ledger = existingLedger ? await readClosureLedger() : await initializeClosureLedger();
    if (!ledger || ledger.events.length) throw new Error('INITIALIZATION_REQUIRES_AN_EMPTY_LEDGER');
    await saveLedgerAnchor(client, ledger);
  });
  console.log(`Storage bucket ready: ${await getObjectStorage().ensureBucket()}`);
} finally {
  await closeDatabase();
}
