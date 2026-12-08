import { loadRootEnv } from '../apps/server/src/infrastructure/load-env.js';
import { closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { audit } from '../apps/server/src/infrastructure/http.js';

await loadRootEnv();
const email = process.argv[2]?.trim().toLowerCase();
const revoke = process.argv[3] === '--revoke';
try {
  if (!email || !/^\S+@\S+$/.test(email) || process.argv.length > 4 || process.argv[3] && !revoke) {
    throw new Error('Usage: node --import tsx scripts/bootstrap-billing-operator.mts <existing-email> [--revoke]');
  }
  await withTransaction(async client => {
    const user = (await client.query('SELECT id,email FROM users WHERE lower(email)=$1', [email])).rows[0];
    if (!user) throw new Error('User not found; create the platform account through the trusted deployment process first.');
    const workspace = (await client.query('SELECT workspace_id FROM memberships WHERE user_id=$1 ORDER BY created_at LIMIT 1', [user.id])).rows[0];
    if (!workspace) throw new Error('Platform account must have an existing workspace membership.');
    if (revoke) await client.query('DELETE FROM platform_billing_operators WHERE user_id=$1', [user.id]);
    else await client.query('INSERT INTO platform_billing_operators(user_id) VALUES($1) ON CONFLICT DO NOTHING', [user.id]);
    await audit(client, workspace.workspace_id, user.id, revoke ? 'billing.operator.revoke.cli' : 'billing.operator.grant.cli', 'user', user.id, crypto.randomUUID());
    console.log(`${revoke ? 'Revoked' : 'Granted'} independent billing-operator access: ${user.email}`);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally { await closeDatabase(); }
